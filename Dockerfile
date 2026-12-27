FROM mcr.microsoft.com/playwright:v1.66.0-noble

WORKDIR /app

COPY package.json ./
RUN npm install --omit=dev

COPY . .

EXPOSE 10000
CMD ["node", "index.js"]
