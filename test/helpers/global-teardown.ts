export default async function globalTeardown(): Promise<void> {
  await global.__PG_CONTAINER__?.stop();
  await global.__REDIS_CONTAINER__?.stop();
}
