import { AnexProvider } from "./anex.provider";

/** Защита IP от WAF/429: троттлинг + circuit breaker на HTTP 403. */
describe("AnexProvider rate limiting", () => {
  afterEach(() => jest.restoreAllMocks());

  it("HTTP 403 открывает circuit breaker и не делает повторных запросов", async () => {
    const fetchMock = jest.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("Access from this IP address is temporarily restricted.", { status: 403 }),
    );
    const provider = new AnexProvider();

    await expect(provider.fetchJson("/search", { A: "1" })).rejects.toThrow(/403/);
    await expect(provider.fetchJson("/search", { A: "1" })).rejects.toThrow(/temporarily unavailable/);

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("запросы сериализуются с минимальной паузой между ними", async () => {
    const fetchMock = jest.spyOn(globalThis, "fetch").mockImplementation(async () =>
      new Response("[]", { status: 200, headers: { "content-type": "application/json" } }),
    );
    const provider = new AnexProvider();
    const startedAt = Date.now();

    await Promise.all([provider.fetchJson("/a", {}), provider.fetchJson("/b", {})]);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(600);
  });
});
