# Processador de áudio digital

Este projeto nasceu como trabalho da disciplina Projeto em Engenharia da Computação I. A ideia é oferecer uma ferramenta didática para experimentar filtros digitais, comparar o sinal no tempo e na frequência e aplicar efeitos em gravações de guitarra sem depender de um editor de áudio profissional.

Pela interface é possível carregar ou gravar um áudio, escolher o filtro, ajustar as frequências de corte e comparar o resultado com o arquivo original. O sistema mostra as formas de onda e o espectro de frequências, permite ouvir as duas versões, editar trechos e baixar o áudio processado.

## O que já está funcionando

- importação de WAV, MP3, M4A e MP4 de áudio;
- gravação pelo microfone;
- filtros passa-baixa, passa-alta e passa-banda;
- implementações FIR e IIR;
- ajuste da ordem e das frequências de corte;
- comparação das formas de onda e da FFT, com escala de frequência e playhead;
- reprodução, pausa, retomada e parada do áudio original e filtrado;
- seleção sincronizada e edição de trechos, com opção de apagar ou manter a seleção;
- desfazer e refazer passo a passo, preservando as duas faixas, os gráficos e os efeitos;
- controles de volume, panorama, mudo e solo;
- presets padrão com explicações, presets personalizados e histórico por sessão;
- aba de guitarra com overdrive, distorção, delay, reverb, chorus e wah-wah;
- bypass individual, presets e histórico específicos para guitarra;
- formas de onda e FFT da guitarra, seleção e edição sincronizada;
- exportação do resultado em WAV.

Arquivos M4A e MP4 são convertidos para WAV no próprio navegador antes do envio ao servidor. O limite por arquivo é de 30 MB. Não existe limite fixo de duração, mas arquivos longos consomem mais memória e podem levar mais tempo para processar.

## Tecnologias usadas

O servidor foi desenvolvido em Python com FastAPI. NumPy e SciPy cuidam do processamento do sinal e dos efeitos, enquanto o SQLite guarda os presets e os históricos de filtros e guitarra. A interface usa HTML, CSS, JavaScript e a Web Audio API. A identificação de sessão separa os dados de cada navegador sem exigir cadastro.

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

Os testes verificam as rotinas de processamento, a análise espectral, os endpoints da API, a persistência dos presets e do histórico e a cadeia de efeitos de guitarra. A suíte atual possui 13 testes automatizados.

## Estrutura do projeto

```text
app/
  audio_processing.py
  config.py
  database.py
  guitar_effects.py
  main.py
  static/
tests/
  test_guitar_effects.py
requirements.txt
setup.ps1
run.ps1
```

`audio_processing.py` concentra filtros, leitura, escrita e FFT. `guitar_effects.py` implementa a cadeia de efeitos da aba Guitarra. `main.py` expõe a API FastAPI e `database.py` inicializa as tabelas SQLite de processamentos e presets. O projeto ainda não possui contas de usuário. Cada navegador recebe um identificador local usado para separar os presets e os históricos.
