# wot-thresholds

Progi MoE i odznak biegłości World of Tanks (EU), odświeżane raz dziennie dla moda „The Best MOD Ever - Tribute: MoE i medale”.

Źródło danych: Wargaming.net Public API. © Wargaming.net. All rights reserved. Projekt nie jest powiązany z Wargaming. Oficjalna strona gry: https://worldoftanks.eu

`thresholds.json`: `moe` to średnie uszkodzenia dla percentyli `moePercentiles`, `xp` to doświadczenie dla percentyli `xpPercentiles` (III, II, I klasa, as pancerny).

`posrednik/`: mały program na Cloudflare Workers dla moda „Battle Assistant”. Przyjmuje numery kont z bitwy i oddaje same oceny WN8 i WNX. Oceny pamięta 14 dni we wspólnej bazie (Cloudflare D1): numer konta, WN8, WNX, liczba bitew i dzień oceny, bez nicków. Raz na dobę workflow „Posrednik ocen” odświeża starsze oceny i publikuje listę wszystkich znanych graczy jako plik statyczny `/oceny.bin`, więc mod pyta program tylko o tych, których na liście nie ma. Klucz Wargaming jest tylko w sekretach.
