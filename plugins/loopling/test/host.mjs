// 测试用的宿主。插件按发布时的方式打包，放进只有 JavaScript 语言本身的环境里跑：
// 应用的插件运行时没有定时器、URL、fetch，这里也没有，用错了测试会直接失败。

import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { buildPlugin } from "reveric-plugin-sdk/build";

async function load() {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const outDir = await mkdtemp(join(tmpdir(), "loopling-"));
  try {
    const { manifest } = await buildPlugin({ root, outDir, typecheck: false });
    const realm = vm.createContext({});
    vm.runInContext(await readFile(join(outDir, manifest.main), "utf8"), realm);
    let provider;
    realm.__revericPlugin.apply({ provider: { register: (handlers) => (provider = handlers) } });
    return { provider, fields: manifest.provider.settings.fields };
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
}

export const { provider, fields } = await load();

/** 应用只收严格的 JSON，这里照样转一遍。 */
export const json = (value) => JSON.parse(JSON.stringify(value));

/** 和应用一样，只读得到 plugin.json 里写过的设置项，密钥和普通设置分开读。 */
const reader = (values, secret) => async (key) => {
  if (!fields[key] || (fields[key].type === "secret") !== secret) throw new Error(`plugin.json has no ${key}`);
  return values[key] ?? fields[key].default ?? null;
};

/**
 * 一次调用的上下文。answer(request) 扮演 loopling，返回 [状态码, 正文]；抛错就是没收到回答。
 * 插件发出的请求按顺序记在 sent 里。
 */
export function host(answer, settings = {}) {
  const sent = [];
  const send = async (request) => {
    sent.push(request);
    const [status, body] = await answer(request);
    return {
      status,
      url: request.url,
      headers: {},
      body: typeof body === "string" ? body : JSON.stringify(body),
    };
  };
  const context = {
    taskId: "gen_ABCDEF123456",
    settings: { get: reader(settings, false) },
    secrets: { get: reader({ apiKey: " lpl_test\n" }, true) },
    http: {
      fetch: async (url, { method = "GET", headers = {}, body, timeoutMs = 20_000 } = {}) => {
        if (timeoutMs > 60_000) throw new Error("the app waits 60 seconds at most");
        return send({ method, url, headers, body: body && JSON.parse(body), timeoutMs });
      },
    },
    files: { upload: (handle, request) => send({ method: "POST", handle, ...request }) },
  };
  return { context, sent };
}
