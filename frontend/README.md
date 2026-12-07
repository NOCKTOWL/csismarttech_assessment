# Yardline Operator Console

Next.js dashboard for the Factory Traffic & Bay Interlock API.

1. Copy `.env.example` to `.env.local` and set `BACKEND_API_URL` to the backend URL.
2. Start the backend from `../backend`.
3. Run `npm install` and `npm run dev`.

The console sends REST requests and WebSocket connections through a same-origin Next.js proxy. The backend URL stays server-side.
