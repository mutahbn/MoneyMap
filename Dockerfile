# MoneyMap API + static web app (served at /app and /api)
FROM node:20-alpine

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY backend ./backend
COPY www ./www

ENV NODE_ENV=production
# Render (and others) set PORT at runtime. Local: docker run -e PORT=4000 -p 4000:4000 ...
ENV PORT=8080

EXPOSE 8080

CMD ["node", "backend/server.js"]
