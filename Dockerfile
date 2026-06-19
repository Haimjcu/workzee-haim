FROM node:22-slim AS build

WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential python3 git && \
    rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json ./
RUN npm ci

COPY tsconfig.json ./
COPY src/ src/
COPY md_files/ md_files/

RUN npm run build

ARG VERTEX_AI_CREDENTIALS_JSON
ARG VERTEX_AI_PROJECT_ID
ARG GCP_LOCATION=us-central1
RUN mkdir -p data && \
    VERTEX_AI_CREDENTIALS_JSON=${VERTEX_AI_CREDENTIALS_JSON} \
    VERTEX_AI_PROJECT_ID=${VERTEX_AI_PROJECT_ID} \
    GCP_LOCATION=${GCP_LOCATION} \
    DOCS_REPO_PATH=./md_files \
    FAISS_INDEX_PATH=./data/faiss_index.bin \
    CHUNKS_METADATA_PATH=./data/chunks_metadata.json \
    node dist/indexer/build-index.js 2>&1

FROM node:22-slim

WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends \
    libgomp1 && \
    rm -rf /var/lib/apt/lists/*

COPY --from=build /app/package.json /app/package-lock.json ./
RUN npm ci --omit=dev

COPY --from=build /app/dist/ dist/
COPY --from=build /app/data/ data/
COPY --from=build /app/src/prompts/ dist/prompts/

EXPOSE 8000

CMD ["node", "dist/index.js"]
