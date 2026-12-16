/** Safe starter compose templates exposed in the web UI. */
export const TEMPLATES = [
  {
    id: 'web-app',
    name: 'Web app + PostgreSQL',
    description: 'App and database with healthchecks, localhost-only port bindings, named volume and bounded logs.',
    compose: `services:
  app:
    image: ghcr.io/example/app:IMAGE_TAG
    restart: unless-stopped
    environment:
      APP_ENV: production
    depends_on:
      db:
        condition: service_healthy
    ports:
      - "127.0.0.1:8080:3000"
    healthcheck:
      test: ["CMD-SHELL", "wget -qO- http://127.0.0.1:3000/health || exit 1"]
      interval: 30s
      timeout: 5s
      retries: 3
      start_period: 20s
    logging:
      options: { max-size: "10m", max-file: "3" }

  db:
    image: postgres:16.4
    restart: unless-stopped
    environment:
      POSTGRES_USER: app
      POSTGRES_PASSWORD: change-me-in-secret-manager
      POSTGRES_DB: app
    volumes:
      - db-data:/var/lib/postgresql/data
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U app -d app"]
      interval: 10s
      timeout: 5s
      retries: 5
    logging:
      options: { max-size: "10m", max-file: "3" }

volumes:
  db-data:
`,
  },
  {
    id: 'postgres',
    name: 'PostgreSQL',
    description: 'PostgreSQL with healthcheck, named volume and localhost port binding.',
    compose: `services:
  postgres:
    image: postgres:16.4
    restart: unless-stopped
    environment:
      POSTGRES_USER: app
      POSTGRES_PASSWORD: change-me-in-secret-manager
      POSTGRES_DB: app
    volumes:
      - pg-data:/var/lib/postgresql/data
    ports:
      - "127.0.0.1:5432:5432"
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U app -d app"]
      interval: 10s
      timeout: 5s
      retries: 5
    logging:
      options: { max-size: "10m", max-file: "3" }

volumes:
  pg-data:
`,
  },
  {
    id: 'uptime-kuma',
    name: 'Uptime Kuma',
    description: 'Single-service monitoring example with healthcheck and named volume.',
    compose: `services:
  uptime-kuma:
    image: louislam/uptime-kuma:1.23.16
    restart: unless-stopped
    volumes:
      - kuma-data:/app/data
    ports:
      - "127.0.0.1:3001:3001"
    healthcheck:
      test: ["CMD", "extra/healthcheck"]
      interval: 30s
      timeout: 5s
      retries: 3
    logging:
      options: { max-size: "10m", max-file: "3" }

volumes:
  kuma-data:
`,
  },
];
