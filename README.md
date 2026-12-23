# Análise de público em tempo real

Sistema da MKAS Drone para o acompanhamento de público do Réveillon na Paulista 2026-2027. São dois links, separados e integrados.

## Link de resultados (cliente)

`index.html`, na raiz. Só mostra: público estimado com mínimo e máximo, os 18 setores da planta separados pelos dois pilotos (com o subtotal de cada lado, a hora de cada medição e os setores pendentes), mapa de calor por quadrantes de 10 m × 10 m, alertas, curva do público, histórico das rodadas, fotos de cada rodada, equipe e aeronaves, relatório geral e impressão. Não tem configuração.

- Lê `publicado.json` (índice das rodadas publicadas pelo operador) e um arquivo por rodada na pasta `rodadas/`. Atualiza sozinho a cada 30 segundos.
- Enquanto não houver rodada publicada, mostra a demonstração de `dados.json`, com números simulados e aviso na tela.
- Rodadas de teste aparecem com o aviso "Teste".
- `operacao.json` traz o cadastro publicado pelo operador (empresa, evento, equipe, pilotos, aeronaves). `mapa.json` é a planta dos 18 setores.

## Link de operação (operador)

Pasta `central/`. Carrega o cartão do drone, lê os dados gravados em cada foto, conta as pessoas no próprio computador, encaixa cada foto na planta pelo GPS, calcula o público pelo método de Jacobs e publica a rodada no link de resultados. As fotos não saem do computador do operador.

Os 18 setores, pela planta oficial, ficam divididos entre dois drones e dois pilotos:

- Drone 01, lado MASP: 10 setores (MASP 01 a MASP 10).
- Drone 02, lado Alameda Santos: 8 setores (Alameda Santos 01 a Alameda Santos 08).

Cada rodada completa tem 18 fotos, uma por setor. A tela separa os setores de cada piloto, mostra o progresso e o subtotal de cada lado, soma os dois, registra a hora de cada medição, avisa os setores pendentes e gera o relatório da rodada (parcial ou completo) para imprimir em PDF. O lado de cada piloto é medido pelas fotos dele; cada pedaço da avenida entra na conta uma vez só.

- Para publicar, o operador usa uma chave de acesso criada pelo dono da conta, guardada só no aparelho dele.
- Cada rodada publicada leva um selo encadeado com o da rodada anterior: mudar um número antigo quebra a corrente.

O número é o público presente ao mesmo tempo no momento de cada medição. Não é o total de pessoas que passaram pelo evento.
