<!-- Conteúdo BOALI · Boali & co -->
# Seta a Seta

Webapp (PWA) para iPhone que avisa por voz, no fone ou no som do carro, sobre radares à frente e o limite de velocidade da via, nas ruas e estradas do estado de São Paulo.

- **Dados:** [Pardal](https://github.com/Murkiriel/pardal), licença ODbL (fontes: ANTT, DNIT, DER-SP, CET-SP, Inmetro, PRF e © colaboradores do OpenStreetMap).
  - Radares: `estados/SP/radares.csv`, baixado direto do repositório do Pardal.
  - Limites: `limites_trechos.csv` do pacote de SP, convertido por `scripts/build_trechos.py` em `data/trechos-SP.bin.gz` (3,3 MB). A action `Atualizar trechos de limite` refaz o arquivo toda segunda.
  - Tudo fica guardado no aparelho e funciona sem internet; o app só baixa de novo o que mudou.
- **Limite da via:** a posição é encaixada no trecho de via mais perto cuja direção bate com o rumo do carro (até 35°). Isso descarta viadutos, ruas transversais e a pista do sentido contrário. Em pistas paralelas no mesmo sentido (marginal expressa e local), o app prefere a via em que já estava e a que combina com a velocidade.
- **Avisos:** dois por radar (a ~500 m, e perto do radar só se estiver acima do limite), troca de limite da via, e "acima do limite" depois de 4 s. Só radares à frente e no sentido fiscalizado.
- **Limitações do iOS:** o GPS de um site só funciona com o app aberto e a tela ligada; a voz precisa de um toque em "Iniciar".

Não é fonte oficial: a sinalização da via sempre prevalece.

## Publicar no GitHub Pages
Settings › Pages › Source: *Deploy from a branch* › Branch `main`, pasta `/ (root)` › Save. O endereço fica `https://<usuario>.github.io/radar-sp/`.

## App iOS nativo (avisos com a tela bloqueada)

O mesmo app empacotado com [Capacitor](https://capacitorjs.com) 9. No iPhone ele usa:
- **GPS em segundo plano** (`@capacitor-community/background-geolocation`, modo `location`): os avisos continuam com a tela bloqueada ou com outro app na frente.
- **Voz nativa do iOS** (plugin próprio `VoiceAlert`, em `ios/App/App/CapacitorView.swift`, modo `audio`): fala com a tela bloqueada, por cima da música, abaixando o volume dela.
- **Tripper Pod da Royal Enfield** (plugin próprio `Tripper`, também em `CapacitorView.swift`, modos `bluetooth-central` e `bluetooth-peripheral`): conecta no Pod (`RE_DISP`), pareia com o PIN, reconecta sozinho quando a moto liga e mostra bússola, velocímetro ou relógio, e a distância até o próximo radar. Os pacotes são montados em `core.js › Tripper`, conforme o protocolo documentado pelos projetos abertos [OpenTripper](https://github.com/OSolerHugo/opentripper) e [WazeTripper](https://github.com/jnsdias/wazetripper). Testado por eles no Android; no iPhone é experimental.
- **Rotas e curva a curva** (plugin próprio `Route`, MapKit): busca de destino e rota pelo Apple Maps. `core.js › navBuild/navProgress` transforma os passos em manobras; a voz fala as curvas e o Tripper mostra a seta, a distância, a próxima manobra e a hora de chegada. Perto de um radar, o canto e a linha de baixo do Pod mostram o radar. Sai da rota, recalcula sozinho.
- **Mapa** (plugin próprio `MapView`): MKMapView em tela cheia, atrás da página (a WebView fica transparente e a `PassWebView` deixa o toque passar para o mapa fora dos cartões). Rota em azul, destino, radares, trocas de limite ao longo da rota e a posição, com o mapa girando no rumo. Arrastar o mapa solta a câmera; ela volta sozinha depois de alguns segundos (Menu › Mapa e rotas) ou no botão Recentralizar. Ajustes, Viagens, Tripper e Como usar ficam no menu (☰). **Favoritos**: a ☆ ao lado de um lugar guarda o destino com um nome (Casa, Trabalho).
- **Viagens**: cada trecho entre Iniciar e Parar fica gravado no aparelho (tempos, distância, velocidades, tempo acima do limite, radares e o trajeto), com exportação em GPX e CSV. Funciona também no webapp.
- Uma cópia da base dentro do app, para funcionar sem internet desde o primeiro uso; com internet, ele busca a base mais nova (radares no Pardal, trechos em `https://mrjr1.github.io/madar/data/`).

### Instalar no seu iPhone com Apple ID grátis (sem conta paga)

Precisa de: um Mac com **Xcode** (App Store) e **Node.js 24** ou mais novo (`brew install node` ou nodejs.org), e um cabo para o iPhone.

1. No Terminal:
   ```sh
   git clone https://github.com/mrjr1/madar.git
   cd madar
   npm install
   npm run ios
   ```
   O último comando prepara o app e abre o projeto no Xcode (na primeira vez ele baixa os pacotes, o que leva 1 ou 2 minutos).
2. No Xcode: **Xcode › Settings › Accounts › +** e entre com o seu Apple ID.
3. No painel da esquerda, clique em **App**, abra a aba **Signing & Capabilities** e, em **Team**, escolha **Seu Nome (Personal Team)**. Se aparecer erro de Bundle Identifier, troque para algo único, por exemplo `app.setaaseta.seunome`.
4. Ligue o iPhone no Mac pelo cabo, desbloqueie-o e toque em **Confiar**. Ative o **Modo de Desenvolvedor** no iPhone: Ajustes › Privacidade e Segurança › Modo de Desenvolvedor (a opção só aparece depois que o Xcode vê o iPhone; ele reinicia).
5. No topo do Xcode, escolha o seu iPhone como destino e clique em **▶ (Run)**.
6. Na primeira vez, o iPhone bloqueia o app de um desenvolvedor desconhecido: vá em Ajustes › Geral › VPN e Gerenciamento de Dispositivos, toque no seu Apple ID e em **Confiar**. Rode de novo pelo Xcode.
7. No app, toque em **Iniciar** e, quando o iOS perguntar, permita a localização **Sempre** (ou em Ajustes › Seta a Seta › Localização › Sempre).

**Limites do Apple ID grátis:** a instalação vale **7 dias**. Depois disso o app não abre até você ligar o iPhone no Mac e clicar ▶ de novo (os ajustes ficam salvos). No máximo 3 apps instalados assim ao mesmo tempo. Com a conta paga (US$ 99/ano) a instalação vale 1 ano e dá para usar o TestFlight.

Para atualizar o app depois de mudanças no repositório: `git pull && npm install && npm run ios` e ▶ no Xcode.

## App Android (setas do Google Maps e do Waze no Tripper Pod)

No Android o app não calcula rota: você navega pelo **Google Maps** ou pelo **Waze**, e o Seta a Seta lê a notificação de navegação deles (recurso oficial do Android, "Acesso a notificações") e manda seta, distância e hora de chegada para o Tripper Pod. Não usa chave nem API paga. Os avisos de radar e de limite por voz continuam iguais aos do iPhone.

### Instalar o APK de testes

1. No celular Android, baixe o APK: `https://github.com/mrjr1/madar/releases/download/android-teste/seta-a-seta-teste.apk`.
2. Abra o arquivo baixado e permita "instalar apps desconhecidos" para o navegador quando o Android pedir.
3. Abra o Seta a Seta, toque em **Iniciar** e permita a **localização** (precisa) e as **notificações**.
4. Menu › **Tripper Pod** › **Permitir a leitura das notificações** e ligue o Seta a Seta na lista.
   - Se o Android disser que é uma "configuração restrita" (acontece com apps instalados por fora da loja, no Android 13 ou mais novo): toque em **Abrir as informações do app**, depois nos três pontinhos (⋮) no canto e em **Permitir configurações restritas**; volte e ligue a leitura.
5. Ainda em Tripper Pod, ligue **Conectar ao Tripper Pod**, permita **Dispositivos por perto** (Bluetooth) e ligue a chave da moto. Na primeira vez, digite o PIN de 6 dígitos que aparece no Pod.
6. Comece uma rota no Google Maps ou no Waze (ou toque em "Para onde vamos?" no app, digite o destino e toque em **Ir**).
7. Se os avisos pararem com a tela apagada, toque em **Deixar o app funcionar com a tela apagada** (Menu › Tripper Pod).

Cada versão de testes instala por cima da anterior (a chave de assinatura de testes fica em `android/app/teste.keystore`).

### Como é feito

- `android/`: projeto Capacitor. A página (`index.html`, `core.js`) é a mesma do iPhone; `android.js` é o mapa (MapLibre GL + OpenFreeMap).
- `NavListener` + `NavParser`: leem a notificação do Maps/Waze. O sentido da manobra sai do texto quando ele diz ("vire à direita") e, quando só vem o nome da rua, do desenho da seta. Em Menu › Tripper Pod, o quadro **Última leitura** mostra o que foi lido e como foi entendido.
- `PodLink` + `PodService`: conexão Bluetooth com o Pod (mesmo protocolo do iPhone), mantida em segundo plano. Se a página estiver parada, a tela de navegação do Pod é montada no lado nativo.
- `VoiceAlertPlugin`: voz pelo sintetizador do Android, abaixando a música enquanto fala.
- O workflow `.github/workflows/android-apk.yml` compila o APK a cada envio para o ramo `android` e publica em `releases/tag/android-teste`.
- Para compilar no computador: Node 24, JDK 21 e Android SDK; `npm ci && npm run android && cd android && ./gradlew assembleDebug`.
