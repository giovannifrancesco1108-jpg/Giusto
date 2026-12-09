# Giusto

Sito e app di Giusto, l'aggregatore di alloggi con intelligenza artificiale: **giustohome.com**.

- `public/index.html`: l'app completa (ospite e host), in un solo file.
- `wrangler.jsonc`: dice a Cloudflare di pubblicare la cartella `public`.
- Pubblicata con un Worker di Cloudflare collegato a questo repository: ogni modifica su `main` va online da sola.
- Su Cloudflare: comando di build vuoto, comando di deploy `npx wrangler deploy`.

Da completare prima del lancio pubblico:
- codice affiliato Stay22 (`STAY22_AID` in `index.html`);
- server su Cloudflare con l'API di Claude per la chat AI sul sito pubblico;
- togliere le strutture dimostrative.
