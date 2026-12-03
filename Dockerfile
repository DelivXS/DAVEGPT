FROM node:20-bookworm-slim

ENV NODE_ENV=production
ENV TZ=Africa/Lagos

WORKDIR /app

RUN apt-get update && \
    apt-get install -y --no-install-recommends \
      ca-certificates \
      curl \
      ffmpeg \
      git \
    && rm -rf /var/lib/apt/lists/*

COPY package.json yarn.lock* ./

RUN corepack enable && \
    yarn install --frozen-lockfile --production=true --ignore-scripts || \
    yarn install --production=true --ignore-scripts

COPY . .

# Pairing sessions and chat memory live here: mount persistent storage on both folders
RUN mkdir -p /app/sessions /app/data

EXPOSE 3000

CMD ["yarn", "start"]
