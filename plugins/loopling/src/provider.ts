// loopling 视频供应商：列模型、传参考文件、下单、查询。
// 接口说明：https://loopling.ai/developers/docs/create-video-generation

import { PluginError } from "reveric-plugin-sdk";
import type {
  HttpResponse,
  ProviderContext,
  ProviderHandlers,
  ProviderReferenceRole,
  ProviderVideoInput,
} from "reveric-plugin-sdk";
import { videoModels } from "./models";

/** 接口的一次回答。不是 JSON 时（例如网关的错误页）body 为 null。 */
interface Answer {
  status: number;
  body: any;
}

function read({ status, body }: HttpResponse): Answer {
  try {
    return { status, body: JSON.parse(body) };
  } catch {
    return { status, body: null };
  }
}

async function address({ settings }: ProviderContext): Promise<string> {
  const value = String((await settings.get("apiBase")) || "https://loopling.ai");
  return value.trim().replace(/(\/v1)?\/*$/, "");
}

async function authorization({ secrets }: ProviderContext): Promise<{ Authorization: string }> {
  return { Authorization: `Bearer ${String(await secrets.get("apiKey")).trim()}` };
}

async function get(path: string, context: ProviderContext): Promise<Answer> {
  return read(
    await context.http.fetch(`${await address(context)}${path}`, { headers: await authorization(context) }),
  );
}

/** 用户自己能解决的拒绝（error.code）。后面总会接上接口的原话，金额、上限和链接都在原话里。 */
const REFUSALS: Record<string, string> = {
  invalid_api_key: "loopling 不认识这个 API Key",
  insufficient_ink: "loopling 账户余额不够",
  key_ink_limit_reached: "这个 API Key 的消费上限到了",
  tier_gated: "loopling 账户要先充值，才能生成视频",
  rate_limit_exceeded: "请求太频繁，请等一分钟再试",
  concurrency_limit: "同时生成的视频太多，请等前面的完成后再试",
  content_rejected: "没有通过内容审核",
  provider_unavailable: "这个模型或分辨率暂时接不了单，请稍后再试",
};

/** loopling 的拒绝 → 应用认识的错误码，加一句给用户看的话。拒绝都不扣费。 */
function refusal({ status, body }: Answer): PluginError {
  const code =
    status === 401
      ? "authentication"
      : status === 429
        ? "rate_limited"
        : [400, 413, 422].includes(status)
          ? "invalid_request"
          : "rejected";
  const error = body?.error;
  return new PluginError(
    code,
    error?.message
      ? `${REFUSALS[error.code] ?? "loopling 没有接受这次请求"}：${error.message}`
      : `loopling 没有正常回答（HTTP ${status}），请检查 API 地址，或稍后再试。`,
  );
}

async function account(context: ProviderContext): Promise<any> {
  const answer = await get("/v1/me", context);
  if (answer.body?.object !== "account") throw refusal(answer);
  return answer.body;
}

/** 应用的请求 → 下单的 JSON。值为 undefined 的字段不会发出去。 */
function order({ request, references }: ProviderVideoInput): object {
  const files = (role: ProviderReferenceRole): string[] | undefined => {
    const refs = references
      .filter((reference) => reference.role === role)
      .map(({ source }) => {
        if (source.kind !== "uploaded") throw new PluginError("invalid_request", "参考文件没有上传到 loopling。");
        return source.ref;
      });
    return refs.length > 0 ? refs : undefined;
  };
  return {
    model: request.modelId,
    // Muse Video 2 在提示词里用 @Image1 指第一张参考图，应用写的是「图片1」。
    prompt:
      request.modelId === "muse-video-2" ? request.prompt.replace(/图片(\d+)/g, "@Image$1") : request.prompt,
    resolution: request.resolution,
    aspect_ratio: request.ratio,
    duration: request.durationSeconds,
    generate_audio: request.audio,
    first_frame_url: files("first_frame")?.[0],
    last_frame_url: files("last_frame")?.[0],
    reference_image_urls: files("reference_image"),
    reference_video_urls: files("reference_video"),
    reference_audio_urls: files("reference_audio"),
    metadata: { client: "reveric" },
  };
}

/** loopling 说「没有下单」时用的状态码，和 5xx 里说同一件事的错误码。 */
const REFUSED = [400, 401, 402, 403, 404, 413, 422, 429];
const REFUSED_5XX = ["provider_error", "provider_unavailable", "rate_limiter_unavailable"];

/** 能不能肯定没有下单。409 是同一个键的另一次请求还没处理完；408、504 之类也可能是代理回的，订单已经转过去了。 */
function refused({ status, body }: Answer): boolean {
  return Boolean(body?.error?.message) && (REFUSED.includes(status) || REFUSED_5XX.includes(body.error.code));
}

/** 失败原因（error.reason）里用户能动手改的几种，其余只说生成失败。 */
const REASONS: Record<string, string> = {
  content_policy: "没有通过内容审核",
  copyright: "内容涉及版权",
  real_person: "素材里有真人",
  reference_download: "参考文件读不出来",
  reference_format: "参考文件的格式不对",
  reference_length: "参考文件的长度不合适",
};

export const provider: ProviderHandlers = {
  async listModels(context) {
    // 清单是公开的，不用带 Key。读不到就报错，应用会留着上次的清单。
    const url = `${await address(context)}/v1/models`;
    const { status, body } = read(await context.http.fetch(url));
    if (!Array.isArray(body?.data)) {
      // 设置页只看错误码：unavailable 显示「无法连接服务」，configuration_required 显示「需要配置」。
      throw new PluginError(
        status === 429 || status >= 500 ? "unavailable" : "configuration_required",
        `${url} 没有返回模型清单（HTTP ${status}）。`,
      );
    }
    return videoModels(body.data);
  },

  async checkConnection(context) {
    try {
      const { key, ink } = await account(context);
      return { accountLabel: `${key.name} · $${ink.usd_payg_equivalent}` };
    } catch (error) {
      // 设置页只给 unauthorized 配了「凭据无效」的说法。
      if ((error as PluginError).code !== "authentication") throw error;
      throw new PluginError("unauthorized", (error as PluginError).message);
    }
  },

  async uploadReference({ file }, context) {
    const answer = read(
      await context.files.upload(file.handle, {
        kind: "multipart",
        url: `${await address(context)}/v1/files`,
        headers: await authorization(context),
        fields: {},
        fileField: "file",
      }),
    );
    if (!answer.body?.id) throw refusal(answer);
    return { ref: answer.body.id };
  },

  video: {
    async submit(input, context) {
      const body = JSON.stringify(order(input));
      // 先读一次账户：连不上、地址不对、Key 不对，在这里都能肯定没有下单，可以直接报失败。
      try {
        await account(context);
      } catch (error) {
        if (error instanceof PluginError) throw new PluginError(error.code, `没有提交。${error.message}`);
        throw new PluginError("rejected", "没有提交：连不上 loopling，请检查网络和 API 地址。");
      }
      const url = `${await address(context)}/v1/video/generations`;
      const request = {
        method: "POST" as const,
        headers: {
          ...(await authorization(context)),
          "Content-Type": "application/json",
          // 任务 id 在提交前已经存进应用。同一个任务不管发几次，loopling 只生成一条、只扣一次。
          "Idempotency-Key": context.taskId,
        },
        body,
        timeoutMs: 60_000,
      };
      for (let attempt = 1; attempt <= 2; attempt++) {
        let answer: Answer;
        try {
          answer = read(await context.http.fetch(url, request));
        } catch {
          continue; // 没收到回答，不知道订单进去没有：用同一个键再问一次。
        }
        if (answer.body?.id) return { status: "submitted", remoteTaskId: answer.body.id };
        // 第二次被拒不算数：Key 和限流在认出重复的键之前就检查，第一次可能已经下了单。
        if (attempt === 1 && refused(answer)) throw refusal(answer);
      }
      throw new PluginError(
        "submission_unknown",
        "没有收到 loopling 的确认，这条可能已经开始生成。请先到 https://loopling.ai/developers/usage?lang=zh 看有没有这条，再决定要不要重新提交。",
      );
    },

    async query({ remoteTaskId }, context) {
      const answer = await get(`/v1/video/generations/${remoteTaskId}`, context);
      const { status, body } = answer;
      if (body?.error?.code === "generation_not_found") {
        throw new PluginError("not_found", "loopling 找不到这条生成。API Key 是不是换了账户？");
      }
      // 读不到不等于生成失败：抛出去，应用过一会儿再查。
      if (status !== 200 || !body) throw refusal(answer);
      switch (body.status) {
        case "queued":
        case "running":
          return { status: body.status };
        case "succeeded":
          // 成片被删掉以后没有 video。
          return body.video
            ? { status: "succeeded", outputs: [{ kind: "url", url: body.video.url }] }
            : { status: "expired" };
        case "failed": {
          const { code, reason, message } = body.error;
          return { status: "failed", error: { code, message: `${REASONS[reason] ?? "生成失败"}：${message}` } };
        }
        case "cancelled":
          return { status: "cancelled" };
        default:
          return { status: "unknown", reason: String(body.status) };
      }
    },
  },
};
