# Análise de público em tempo real

Sistema da MKAS Drone para o acompanhamento de público do Réveillon na Paulista 2026-2027. São dois links, separados e integrados.

## Link de resultados (cliente)

`index.html`, na raiz. Só mostra: onde está mais cheio agora (os setores em ordem de lotação, com as ruas, a tendência e o que ficou sem medição), público estimado com mínimo e máximo, os 18 setores da planta (com o subtotal de cada lado da avenida e de cada piloto, a hora de cada medição e os setores pendentes), mapa de calor por quadrantes de 10 m × 10 m, alertas, curva do público, histórico das rodadas, fotos de cada rodada, equipe e aeronaves, relatório geral e impressão. Não tem configuração.

- Lê `publicado.json` (índice das rodadas publicadas pelo operador) e um arquivo por rodada na pasta `rodadas/`. Atualiza sozinho a cada 30 segundos.
- Enquanto não houver rodada publicada, mostra a demonstração de `dados.json`, com números simulados e aviso na tela.
- Rodadas de teste aparecem com o aviso "Teste".
- `operacao.json` traz o cadastro publicado pelo operador (empresa, evento, equipe, pilotos, aeronaves). `mapa.json` é a planta dos 18 setores.

## Link de operação (operador)

Pasta `central/`. Carrega o cartão do drone, lê os dados gravados em cada foto, conta as pessoas no próprio computador, encaixa cada foto na planta pelo GPS, calcula o público pelo método de Jacobs e publica a rodada no link de resultados. As fotos não saem do computador do operador.

Os 18 setores são os da planta oficial. Dois drones voam ao mesmo tempo, cada um em cima do eixo da avenida, e cobrem os dois lados do seu trecho:

- Drone 01, trecho 1, da R. Haddock Lobo à Al. Casa Branca: 10 setores (MASP 01 a 05 e Alameda Santos 01 a 05).
- Drone 02, trecho 2, da Al. Casa Branca à Al. Joaquim Eugênio de Lima: 8 setores (MASP 06 a 10 e Alameda Santos 06 a 08).

A 70 m de altura são 22 fotos por rodada (12 e 10), com pelo menos 25% de sobreposição entre fotos seguidas, e a avenida inteira fica medida. Cada pedaço da avenida usa uma foto só, a que passou mais perto dele: ninguém entra na conta duas vezes. A tela mostra o progresso e o subtotal de cada piloto, soma os dois, registra a hora de cada medição, avisa os setores pendentes e os pontos da rota que ficaram sem foto, e gera o relatório da rodada (parcial ou completo) para imprimir em PDF. No Cadastro dá para voltar à divisão por lado (um drone em cada lado, uma foto por setor).

- Para publicar, o operador usa uma chave de acesso criada pelo dono da conta, guardada só no aparelho dele.
- Cada rodada publicada leva um selo encadeado com o da rodada anterior: mudar um número antigo quebra a corrente.

O número é o público presente ao mesmo tempo no momento de cada medição. Não é o total de pessoas que passaram pelo evento.
