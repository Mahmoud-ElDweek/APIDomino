/** Runtime settings from the environment (defaults match docker-compose.yml). */
const redis = new URL(process.env.REDIS_URL ?? "redis://localhost:56379");

export const settings = {
  databaseUrl: process.env.DATABASE_URL ?? "postgresql://apidomino:apidomino@localhost:55432/apidomino",
  redis: { host: redis.hostname, port: Number(redis.port || 6379) },
  port: Number(process.env.PORT ?? 3001),
  webOrigin: process.env.WEB_ORIGIN ?? "http://localhost:3000",
  queue: "analyses",
};
