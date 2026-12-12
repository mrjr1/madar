<!-- Conteúdo BOALI · Boali & co -->
# Radar SP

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
