# Análise de público em tempo real

Sistema da MKAS Drone para o acompanhamento de público do Réveillon na Paulista 2026-2027. São dois links, separados e integrados.

## Link de resultados (cliente)

`index.html`, na raiz. Só mostra: público estimado com mínimo e máximo, as 18 quadras da planta, mapa de calor por quadrantes de 10 m × 10 m, alertas, curva do público, histórico das rodadas, fotos de cada rodada, equipe e aeronaves, relatório geral e impressão. Não tem configuração.

- Lê `publicado.json` (índice das rodadas publicadas pelo operador) e um arquivo por rodada na pasta `rodadas/`. Atualiza sozinho a cada 30 segundos.
- Enquanto não houver rodada publicada, mostra a demonstração de `dados.json`, com números simulados e aviso na tela.
- Rodadas de teste aparecem com o aviso "Teste".
- `operacao.json` traz o cadastro publicado pelo operador (empresa, evento, equipe, aeronaves). `mapa.json` é a planta das 18 quadras.

## Link de operação (operador)

Pasta `central/`. Carrega o cartão do drone, lê os dados gravados em cada foto, conta as pessoas no próprio computador, encaixa cada foto na planta pelo GPS, calcula o público pelo método de Jacobs, confere os pontos da rota e publica a rodada no link de resultados. As fotos não saem do computador do operador.

- Para publicar, o operador usa uma chave de acesso criada pelo dono da conta, guardada só no aparelho dele.
- Cada rodada publicada leva um selo encadeado com o da rodada anterior: mudar um número antigo quebra a corrente.

O número é o público presente ao mesmo tempo no momento de cada medição. Não é o total de pessoas que passaram pelo evento.
