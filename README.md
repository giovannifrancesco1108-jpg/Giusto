# Giusto

Sito e app di Giusto, l'aggregatore di alloggi con intelligenza artificiale: **giustohome.com**.

- `public/index.html`: l'app completa (ospite e host), in un solo file.
- `src/worker.js`: serve il sito e risponde a `/api/ai` con l'AI di Cloudflare (Workers AI, Llama 3.3 70B, piano gratuito: 10.000 neuroni al giorno, circa 100 ricerche).
- `wrangler.jsonc`: configurazione (cartella `public`, collegamento all'AI).
- Pubblicata con un Worker di Cloudflare collegato a questo repository: ogni modifica su `main` va online da sola.
- Su Cloudflare: comando di build vuoto, comando di deploy `npx wrangler deploy`.

Da completare prima del lancio pubblico:
- codice affiliato Stay22 (`STAY22_AID` in `index.html`);
- togliere le strutture dimostrative.
