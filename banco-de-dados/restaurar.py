"""Cria um banco novo da entrega sem substituir dados existentes."""
from pathlib import Path
import argparse
import shutil
import sqlite3


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--modo', choices=('vazio', 'seed', 'backup'), default='seed')
    parser.add_argument('--destino', type=Path, help='Pasta de dados alternativa')
    args = parser.parse_args()
    source = Path(__file__).resolve().parent
    project = source.parent / 'codigo-fonte'
    if not project.is_dir():
        project = source.parent
    destination = (args.destino or project / '.data').resolve()
    database = destination / 'audio_lab.sqlite3'
    if database.exists():
        parser.error(f'O banco já existe: {database}. Use outro --destino; nenhum dado foi substituído.')
    if args.modo != 'vazio':
        for file in (source / 'audios-demo').rglob('*.wav'):
            target = destination / file.relative_to(source / 'audios-demo')
            if target.exists():
                parser.error(f'O arquivo já existe: {target}. Use outro --destino.')
    destination.mkdir(parents=True, exist_ok=True)
    with sqlite3.connect(database) as connection:
        if args.modo == 'backup':
            connection.executescript((source / 'backup.sql').read_text(encoding='utf-8'))
        else:
            connection.executescript((source / 'schema.sql').read_text(encoding='utf-8'))
            if args.modo == 'seed':
                connection.executescript((source / 'seed.sql').read_text(encoding='utf-8'))
        if args.modo != 'vazio':
            for file in (source / 'audios-demo').rglob('*.wav'):
                target = destination / file.relative_to(source / 'audios-demo')
                target.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(file, target)
            for table, column, folder in [('process_jobs','original_path','original'),('process_jobs','processed_path','processed'),('guitar_jobs','processed_path','guitar')]:
                for key, old in connection.execute(f'SELECT id, {column} FROM {table}').fetchall():
                    filename = Path(old.replace('\\', '/')).name
                    connection.execute(f'UPDATE {table} SET {column}=? WHERE id=?', (str(destination / folder / filename), key))
        assert connection.execute('PRAGMA integrity_check').fetchone()[0] == 'ok'
    print(f'Banco criado ({args.modo}): {database}')
    if args.destino:
        print(f'Para usar esta pasta no PowerShell: $env:AUDIO_LAB_DATA_DIR = "{destination}"')


if __name__ == '__main__':
    main()
