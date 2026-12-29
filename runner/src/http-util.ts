// Pedaços de HTTP que o servidor e as rotas de provedor dividem.
import http from "node:http";

export const CORPO_MAX = 5 * 1024 * 1024;

export function json(res: http.ServerResponse, corpo: unknown, status = 200): void {
  const texto = JSON.stringify(corpo);
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(texto);
}

export async function lerCorpo(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    // Junta os bytes e decodifica uma vez: um acento partido entre dois pedaços viraria outro caractere.
    const pedacos: Buffer[] = [];
    let bytes = 0;
    req.on("data", (pedaco: Buffer) => {
      pedacos.push(pedaco);
      bytes += pedaco.length;
      if (bytes > CORPO_MAX) {
        reject(new Error(`corpo acima de ${CORPO_MAX} bytes`));
        req.destroy();
      }
    });
    req.on("end", () => {
      const dados = Buffer.concat(pedacos).toString("utf8");
      if (!dados.trim()) return resolve({});
      try {
        const o = JSON.parse(dados) as unknown;
        if (!o || typeof o !== "object" || Array.isArray(o)) throw new Error("o corpo precisa ser um objeto JSON");
        resolve(o as Record<string, unknown>);
      } catch (err) {
        reject(new Error(`corpo não é JSON válido: ${err instanceof Error ? err.message : err}`));
      }
    });
    req.on("error", reject);
  });
}

/** Erro no formato de sempre: o que falhou, como resolver, e um código que o painel testa. */
export function erro(res: http.ServerResponse, status: number, code: string, error: string, howToFix: string): void {
  json(res, { success: false, error, howToFix, code }, status);
}

/** Entrega um POST de hook à sessão. No PermissionRequest aceito, a resposta fica aberta até a decisão da pessoa,
 *  e a conexão que fecha antes (hook morto) retira o pedido. */
export function atenderHook<P>(
  dona: {
    receberHook(p: P, responder: (decisao: "aprovar" | "negar" | null) => void): { ok: boolean; motivo?: string; pedido?: string };
    desistirPermissao?(pedido: string): void;
  },
  corpo: P,
  res: http.ServerResponse,
): { ok: boolean; motivo?: string; pedido?: string } {
  const r = dona.receberHook(corpo, (decisao) => {
    if (!res.writableEnded && !res.destroyed) json(res, { success: true, ...(decisao ? { decisao } : {}) });
  });
  const pedido = r.pedido;
  if (!pedido) json(res, { success: r.ok, ...(r.motivo ? { reason: r.motivo } : {}) });
  else if (res.destroyed) dona.desistirPermissao?.(pedido);
  else res.on("close", () => dona.desistirPermissao?.(pedido));
  return r;
}
