# Banco SQLite da entrega

O sistema não usa MySQL nem exige um servidor separado de banco. `app/database.py` cria o esquema SQLite automaticamente. Não há login ou senha. Todos os navegadores que acessam essa instalação compartilham a biblioteca local.

## Criação e dados iniciais

Pare o servidor antes da restauração. Na raiz do repositório Git:

```powershell
python banco-de-dados/restaurar.py --modo seed
```

No ZIP, a partir de `codigo-fonte/`, execute:

```powershell
python ../banco-de-dados/restaurar.py --modo seed
```

O script usa somente a biblioteca padrão do Python e cria `.data/audio_lab.sqlite3` e as pastas de áudio no código-fonte. Se o banco já existir, ele interrompe sem substituí-lo. Para experimentar sem tocar em dados existentes:

```powershell
python ../banco-de-dados/restaurar.py --modo seed --destino C:/dados/audio-entrega
$env:AUDIO_LAB_DATA_DIR = 'C:/dados/audio-entrega'
./run.ps1
```

Use o caminho do restaurador correspondente à sua estrutura (Git ou ZIP).

## Opções de restauração

- `--modo vazio`: executa `schema.sql`, sem dados iniciais. Iniciar o aplicativo normalmente também cria esse esquema.
- `--modo seed`: executa `schema.sql` e `seed.sql` e copia os WAVs sintéticos de `audios-demo/`.
- `--modo backup`: restaura `backup.sql` e copia os mesmos WAVs. O dump contém esquema e dados demonstrativos completos.

O seed é para banco novo, não deve ser reaplicado em uma biblioteca populada. Há dois experimentos de filtros, um de guitarra, um preset de filtros e um preset de guitarra, todos gerados para esta entrega. Os sons têm seis segundos e trechos de 440, 1500 e 3000 Hz. Não são músicas comerciais. O dump não é uma cópia da biblioteca pessoal dos autores.

Os caminhos no SQL são portáveis; o restaurador os converte para a pasta escolhida. Importar apenas o SQL em um visualizador permite consultar tabelas, mas a reprodução depende dos WAVs e de seus caminhos corretos. Por isso, prefira o restaurador fornecido.

## Modelo físico e integridade

O diagrama ER representa cinco tabelas: `process_jobs`, `presets`, `guitar_jobs`, `guitar_presets` e `application_settings`. As quatro primeiras usam `id` como chave primária; a última usa `key`. `session_id` identifica logicamente a biblioteca, mas não é uma chave estrangeira declarada. Não há tabela de usuários nem relações com integridade referencial entre essas tabelas. Presets têm unicidade em `(session_id, name)`. Os arquivos de áudio ficam fora do SQLite.

## Backup de uma biblioteca real

Conserve o SQLite e as pastas `original/`, `processed/` e `guitar/` juntos. Com o servidor parado, copie toda a pasta `.data/`; assim também são preservados eventuais arquivos WAL existentes. Para cópia com o banco em uso, utilize a API de backup do SQLite e copie os áudios correspondentes. As cópias automáticas em `.data/backups/` contêm o banco anterior à recuperação e não incluem os áudios.

Para restaurar uma cópia integral real, com o servidor parado, coloque-a em uma pasta nova e configure `AUDIO_LAB_DATA_DIR` para essa pasta. Na abertura, o aplicativo tenta reparar caminhos antigos pelos nomes dos arquivos presentes nas subpastas. O restaurador desta entrega não substitui nem mistura uma biblioteca real.
