# wot-thresholds

Progi MoE i odznak biegłości World of Tanks (EU), odświeżane raz dziennie dla moda „The Best MOD Ever - Tribute: MoE i medale”.

Źródło danych: Wargaming.net Public API. © Wargaming.net. All rights reserved. Projekt nie jest powiązany z Wargaming. Oficjalna strona gry: https://worldoftanks.eu

`thresholds.json`: `moe` to średnie uszkodzenia dla percentyli `moePercentiles`, `xp` to doświadczenie dla percentyli `xpPercentiles` (III, II, I klasa, as pancerny).

`posrednik/`: mały program na Cloudflare Workers dla moda „Battle Assistant”. Przyjmuje numery kont z bitwy i oddaje same oceny WN8. Klucz Wargaming jest tylko w sekretach.
