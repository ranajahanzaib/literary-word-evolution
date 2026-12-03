# Local container deployment

The Compose setup serves a prebuilt Lexicon Atlas profile. It does not download PG-19 or train models in a container. Build and validate the local artifacts before starting the services:

```sh
make data-sample
make train-sample
make semantic-sample
make distributional-sample
```

Then create an environment file and start the services:

```sh
cp .env.example .env
docker compose up --build -d
docker compose ps
```

Open `http://localhost:3000`. The Go API is available only on the Compose network at `api:8080`. The web container calls it internally and also mounts the local data tree read-only for routes that read source passages, research manifests, and generated analysis artifacts directly. Both services use the same dataset, model, and analysis files from `./data`; this host directory is the persistent artifact volume and is excluded from the images and Git.

The API health check reads `/api/v1/corpus`, so it waits for a usable starter artifact. The web health check requests the application homepage. Compose waits for API health before starting the web service. The API handles `SIGTERM` and allows up to five seconds for graceful shutdown; Compose allows ten seconds for API shutdown and twenty seconds for Next.js.

By default, Compose binds the web port to `127.0.0.1`. For an external deployment, place a TLS reverse proxy in front of the app and set `LEXICON_WEB_BIND` to the protected host interface; do not expose the app directly over public HTTP. Set `LEXICON_WEB_PORT` to change the host port. API rate limits and request deadlines can be configured with `ATLAS_API_RATE_LIMIT_PER_MINUTE` and `ATLAS_API_REQUEST_TIMEOUT`. See `.env.example` for defaults.

Update generated data on the host, stop the services, then restart them to load the new files:

```sh
docker compose down
make data-sample
make train-sample
make semantic-sample
make distributional-sample
docker compose up -d
```

Inspect service logs with `docker compose logs -f web api` and stop the stack with `docker compose down`. The Go API and Next.js app remain independently runnable with `make dev-api` and `make dev`; the offline data and model workflows remain host commands.
