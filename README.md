# wot-thresholds

Progi MoE i odznak biegłości World of Tanks (EU), odświeżane raz dziennie dla moda „The Best MOD Ever - Tribute: MoE i medale”.

Źródło danych: Wargaming.net Public API. © Wargaming.net. All rights reserved. Projekt nie jest powiązany z Wargaming. Oficjalna strona gry: https://worldoftanks.eu

`thresholds.json`: `moe` to średnie uszkodzenia dla percentyli `moePercentiles`, `xp` to doświadczenie dla percentyli `xpPercentiles` (III, II, I klasa, as pancerny).

`posrednik/`: mały program na Cloudflare Workers dla moda „Battle Assistant”. Przyjmuje numery kont z bitwy i oddaje same oceny WN8 i WNX. Oceny pamięta 14 dni we wspólnej bazie (Cloudflare D1): numer konta, WN8, WNX, liczba bitew i dzień oceny, bez nicków. Raz na dobę workflow „Posrednik ocen” odświeża starsze oceny i publikuje listę wszystkich znanych graczy jako plik statyczny `/oceny.bin`, więc mod pyta program tylko o tych, których na liście nie ma. Ta sama noc liczy średnie oceny klanów spotkanych w bitwach (`/klany.bin`: tag, średni WN8 i WNX, liczba graczy w próbce), z najwyżej 10 000 dobranych graczy na noc. W bazie są numery tych klanów, bez listy ich graczy. Osobny krok (`historia.mjs`) co 7 dni zapisuje w drugiej bazie stan konta (sumy i liczbę bitew na czołgach, bez nicków) i z różnicy stanów liczy oceny z ostatnich ok. 1000 bitew: `/recent.bin`, układ jak `/oceny.bin`, a bitwy to te, z których policzono ocenę. Niepotrzebne stany są kasowane, najpóźniej po roku. Konta skasowane w Wargaming co noc wypadają z obu baz i z list (`sprzatanie.mjs`), a listę kont przysłaną przez Wargaming usuwa workflow „Usuniecie kont” (`narzedzia/usun.mjs`). Klucz Wargaming jest tylko w sekretach.
