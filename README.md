# Análise de público em tempo real

Painel da MKAS Drone para o acompanhamento de público do Réveillon na Paulista 2026-2027.

**Situação em 21/12/2026: demonstração. Os números mostrados são simulados e não são medição real.**

## Como funciona

- `index.html` é a página do painel. Não depende de nenhum serviço: abre em qualquer navegador.
- `dados.json` traz os números. A página lê esse arquivo e se atualiza sozinha a cada 30 segundos.
- A cada rodada de medição, o programa que roda no local grava um `dados.json` novo e envia para este repositório.

## O que o painel mostra

- Total estimado de público, com mínimo e máximo.
- As 18 quadras da planta, com pessoas e porcentagem da lotação.
- Mapa de calor por quadrantes de 10 m × 10 m.
- Alertas de atenção e crítico.
- Curva do público ao longo do evento e histórico das rodadas.
- Fotos de cada rodada, equipe técnica e aeronaves.
- Botão para imprimir o relatório da rodada.

O número é o público presente ao mesmo tempo no momento de cada medição. Não é o total de pessoas que passaram pelo evento.
