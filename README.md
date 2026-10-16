# Processador de áudio digital

Este projeto nasceu como trabalho da disciplina Projeto em Engenharia da Computação I. A ideia foi montar uma ferramenta simples para experimentar filtros digitais sem depender de um editor de áudio profissional.

Pela interface é possível carregar um áudio, escolher o filtro, ajustar as frequências de corte e comparar o resultado com o arquivo original. O sistema mostra a forma de onda e o espectro de frequências, permite ouvir as duas versões e baixar o áudio processado.

## O que já está funcionando

- importação de WAV, MP3, M4A e MP4 de áudio;
- filtros passa-baixa, passa-alta e passa-banda;
- implementações FIR e IIR;
- ajuste da ordem e das frequências de corte;
- comparação da forma de onda e da FFT;
- reprodução do áudio original e filtrado;
- gravação pelo microfone;
- seleção e corte de trechos;
- controles de volume, panorama, mudo e solo;
- presets e histórico por sessão;
- exportação do resultado em WAV.

Arquivos M4A e MP4 são convertidos para WAV no próprio navegador antes do envio. O limite por arquivo é de 30 MB e a duração máxima é de cinco minutos.

## Tecnologias usadas

O servidor foi desenvolvido em Python com FastAPI. NumPy e SciPy cuidam do processamento do sinal, enquanto o SQLite guarda os presets e o histórico. A interface usa HTML, CSS, JavaScript e a Web Audio API.

## Como executar no Windows

Abra o PowerShell na pasta do projeto e prepare o ambiente:

```powershell
.\setup.ps1
```

Depois inicie a aplicação:

```powershell
.\run.ps1
```

O sistema ficará disponível em `http://127.0.0.1:8000`.

## Testes

Com o ambiente virtual criado, execute:

```powershell
.\.venv\Scripts\python.exe -m pytest -q
```

Os testes verificam as rotinas de processamento, os endpoints da API e a persistência dos presets e do histórico.

## Estrutura do projeto

```text
app/
  audio_processing.py
  config.py
  database.py
  main.py
  static/
tests/
requirements.txt
setup.ps1
run.ps1
```

O projeto ainda não possui contas de usuário. Cada navegador recebe um identificador local usado para separar os presets e o histórico.
