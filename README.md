# Processador de áudio digital

## Integrantes

- Renato Minoru Silva Nishikawa — autoria e apresentação do trabalho.
- João Vitor Dias Mitzuiama — autoria e apresentação do trabalho.

## Repositório

https://github.com/Renato15767/processador-audio-digital

Para obter o código pelo Git:

```powershell
git clone https://github.com/Renato15767/processador-audio-digital.git
cd processador-audio-digital
```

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
- reprodução dos experimentos salvos com pausa e retomada no mesmo botão, nas duas abas;
- seleção sincronizada e edição de trechos, com opção de apagar ou manter a seleção;
- desfazer e refazer passo a passo, preservando as duas faixas, os gráficos e os efeitos;
- controles de volume, panorama, mudo e solo;
- presets padrão com explicações, presets personalizados e histórico persistente;
- aba de guitarra com overdrive, distorção, delay, reverb, chorus e wah-wah;
- bypass individual, presets e histórico específicos para guitarra;
- formas de onda e FFT da guitarra, seleção e edição sincronizada;
- exportação do resultado em WAV.

Arquivos M4A e MP4 são convertidos para WAV no próprio navegador antes do envio ao servidor. O limite por arquivo é de 30 MB. Não existe limite fixo de duração, mas arquivos longos consomem mais memória e podem levar mais tempo para processar.

Na interface, a FFT é estimada com até 32 janelas Hann de 1024 amostras distribuídas pelo áudio. O mesmo cálculo é usado ao aplicar os efeitos, cortar trechos, desfazer e refazer. A API também retorna uma FFT integral com normalização própria; seus valores não são idênticos aos da estimativa mostrada no navegador. O gráfico mantém a curva do original mesmo antes de aplicar efeitos.

As duas abas compartilham o áudio original. Apagar ou manter uma seleção recorta o mesmo intervalo nas faixas original, filtrada e de guitarra que estiverem carregadas. Desfazer e refazer restauram um passo por vez e recalculam os gráficos. Esse histórico de edição fica na memória e é perdido ao recarregar a página; os cortes não sobrescrevem automaticamente os experimentos já salvos. Para conservar o áudio editado, baixe o resultado. Durante uma edição, os botões de corte, desfazer e refazer ficam temporariamente bloqueados para evitar operações simultâneas.

## Tecnologias usadas

O servidor foi desenvolvido em Python com FastAPI. NumPy e SciPy cuidam do processamento do sinal e dos efeitos, enquanto o SQLite guarda os presets e os históricos de filtros e guitarra. A interface usa HTML, CSS, JavaScript e a Web Audio API. A instalação possui uma biblioteca local compartilhada pelos navegadores que acessam esse servidor, sem exigir cadastro.

Os registros ficam em `.data/audio_lab.sqlite3`, e os áudios nas subpastas `original`, `processed` e `guitar`. Na primeira abertura após a atualização, o aplicativo reúne os registros das sessões antigas nessa biblioteca, preservando os experimentos e os presets. Se houver presets com o mesmo nome, os recuperados recebem um sufixo. Antes da recuperação, uma cópia do SQLite é criada em `.data/backups/`. Para guardar uma cópia completa do projeto com seus dados, copie toda a pasta `.data`, pois o SQLite armazena os caminhos dos áudios, não os arquivos de som.

O identificador da biblioteca fica no próprio banco. Por isso, reiniciar o servidor, limpar o armazenamento do navegador ou alternar entre `localhost` e `127.0.0.1` mantém o acesso aos mesmos registros. O menu **Arquivo** apenas abre a seleção de áudio.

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

O ambiente foi validado com Python 3.12. O Node.js é necessário apenas para os testes JavaScript. Nenhuma chave ou senha é exigida. O arquivo `.env.example` documenta a configuração opcional `AUDIO_LAB_DATA_DIR`; o sistema lê essa variável do ambiente e não carrega `.env` automaticamente.

## Banco e documentos da entrega

O SQLite é criado automaticamente ao iniciar o servidor. Para começar com os áudios sintéticos e presets da entrega, execute o restaurador **antes da primeira inicialização**, com o servidor parado:

```powershell
python banco-de-dados/restaurar.py --modo seed
```

No ZIP, abra o terminal em `codigo-fonte/` e use `python ../banco-de-dados/restaurar.py --modo seed`. O restaurador se recusa a substituir um banco existente. Consulte `banco-de-dados/instrucoes-banco.md` (na pasta ao lado de `codigo-fonte/` no ZIP) para criação vazia, restauração SQL e cópia integral de dados.

Os scripts `schema.sql`, `seed.sql` e `backup.sql` e o diagrama ER acompanham a entrega. O seed e o backup contêm somente dados demonstrativos e sons sintéticos; não incluem a biblioteca pessoal do computador de desenvolvimento. O esquema físico atual não declara chaves estrangeiras entre as cinco tabelas.

As referências em ABNT estão em `referencias/referencias-abnt.pdf`, com links em `referencias/links-consultados.md`. O artigo final e o manual ficam em `documentacao/`. No ZIP, essas pastas ficam ao lado de `codigo-fonte/`; no Git, ficam na raiz do repositório.

Para encerrar, pressione **Ctrl+C** no terminal do servidor. Para abrir novamente, execute `./run.ps1` na pasta do projeto. Após atualizar os arquivos, use **Ctrl+F5** no navegador para carregar a interface mais recente. O processamento da guitarra ocorre após a gravação ou importação, sem monitoramento dos efeitos em tempo real.

## Testes

Com o ambiente virtual criado, execute:

```powershell
.\.venv\Scripts\python.exe -m pytest -q
```

Os testes em Python verificam o processamento, a análise espectral, os endpoints da API, os efeitos de guitarra e a persistência dos dados. A recuperação da biblioteca também é verificada com sessões antigas, presets de nomes repetidos, mudança de pasta, aberturas simultâneas e falhas durante a migração.

Os testes usam uma pasta temporária e não alteram a biblioteca local da apresentação.

Com o Node.js instalado, também é possível executar os testes da interface, que verificam a recuperação do identificador da biblioteca, a pausa e retomada dos experimentos e o recálculo da FFT após cortes:

```powershell
node --test tests/frontend_regressions.mjs
```

Os testes de edição verificam vários passos de corte, manutenção da seleção, desfazer e refazer nas duas abas, com e sem efeitos, comparando a duração das faixas e as curvas da FFT.

## Estrutura do projeto

```text
app/
  audio_processing.py
  config.py
  database.py
  guitar_effects.py
  main.py
  static/
    app.js
    index.html
    styles.css
tests/
  conftest.py
  frontend_regressions.mjs
  test_api.py
  test_audio_processing.py
  test_guitar_effects.py
  test_library.py
requirements.txt
setup.ps1
run.ps1
```

`audio_processing.py` concentra filtros, leitura, escrita e FFT. `guitar_effects.py` implementa a cadeia de efeitos da aba Guitarra. `main.py` expõe a API FastAPI e `database.py` inicializa as tabelas SQLite e recupera a biblioteca local de processamentos e presets. O projeto ainda não possui contas de usuário; os navegadores conectados à mesma instalação acessam a mesma biblioteca.

Os comentários com o marcador `ARQ-` ajudam a localizar os trechos usados na explicação da arquitetura e do código. Os áudios de demonstração em `musicas_teste/`, o ambiente virtual, o banco e seus backups não são versionados. A pasta `.data` é criada automaticamente ao executar o sistema; uma instalação nova começa sem os experimentos do computador de desenvolvimento.
