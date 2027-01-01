// 不联网：host.mjs 扮演应用，每个用例自己扮演 loopling。

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { host, json, provider } from "./host.mjs";

// 2026-12-26 从 https://loopling.ai/v1/models 的真实回答里摘了五个形状不同的模型。
const LIST = JSON.parse(await readFile(new URL("models.json", import.meta.url), "utf8"));
const ACCOUNT = { object: "account", key: { name: "studio" }, ink: { usd_payg_equivalent: 12.5 } };

/** 账户正常，其余请求由 answer 回答。 */
const loopling = (answer) => host((request) => (request.url.endsWith("/v1/me") ? [200, ACCOUNT] : answer(request)));
const refused = (code, message = "…") => ({ error: { type: "error", code, message } });
const lost = () => {
  throw new Error("timeout");
};

/** 应用交来的一次提交。references 写成 [角色, 上传后的文件 id]。 */
const shot = (request, ...references) => ({
  request: {
    modelId: "happywan",
    prompt: "雨夜，她推开门。",
    mode: "text",
    ratio: "9:16",
    resolution: "480p",
    durationSeconds: 2,
    audio: true,
    ...request,
  },
  references: references.map(([role, ref]) => ({ role, source: { kind: "uploaded", ref } })),
});

const models = async (list) => json(await provider.listModels(host(() => [200, { data: list }]).context));

test("models of different shapes are declared as the documentation states them", async () => {
  const six = "21:9 16:9 4:3 1:1 3:4 9:16";
  const frames = "text first_frame first_last_frame";
  // 时长、分辨率、比例、模式、[参考总数, 图片, 视频, 声音]、能不能关声音、提示词字数。
  // 抄自 https://loopling.ai/developers/docs/create-video-generation.md 的字段说明和模型表。
  const documented = {
    "pixverse-v7": ["4-60", "480p 720p 1080p 2k", "21:9 16:9 3:2 4:3 1:1 3:4 2:3 9:16 adaptive", "text first_frame reference", [40, 30, 5, 5], true, 20000],
    // 没有参考。应用把首尾帧也算进数量，所以是两张图。
    "kling-4.5": ["3-45", "480p 1080p", six, frames, [2, 2, 0, 0], false, 22000],
    happywan: ["2-45", "480p 720p 1080p", `${six} adaptive`, `${frames} reference`, [70, 50, 10, 10], true, 25000],
    "magi-2": ["4-30", "1080p", six, "text reference", [20, 10, 5, 5], false, 15000],
    "seedance-2.0-fast": ["4-15", "480p 720p", `${six} adaptive`, `${frames} reference`, [12, 9, 3, 3], true, 15000],
  };
  const declared = {};
  for (const { id, capabilities: can, requestDefaults } of await models(LIST)) {
    const count = (kind) => can.references[kind]?.maxCount ?? 0;
    declared[id] = [
      `${can.durations[0]}-${can.durations.at(-1)}`,
      can.resolutions.join(" "),
      can.ratios.join(" "),
      can.modes.join(" "),
      [can.maxReferences, count("image"), count("video"), count("audio")],
      requestDefaults?.audio === true,
      can.maxPromptCharacters,
    ];
    assert.equal(can.durations.length, can.durations.at(-1) - can.durations[0] + 1, id);
    assert.equal(can.frameRoles.length, can.modes.filter((mode) => mode.endsWith("_frame")).length, id);
  }
  assert.deepEqual(declared, documented);
});

test("one declaration in full", async () => {
  const [model] = await models(LIST.filter(({ id }) => id === "seedance-2.0-fast"));
  const length = { minDurationMs: 2000, maxDurationMs: 15000, maxTotalDurationMs: 15000 };
  assert.deepEqual(model, {
    kind: "video",
    id: "seedance-2.0-fast",
    name: "Seedance 2.0 Fast",
    capabilities: {
      ratios: ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16", "adaptive"],
      resolutions: ["480p", "720p"],
      durations: [4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
      modes: ["text", "first_frame", "first_last_frame", "reference"],
      frameRoles: ["first_frame", "last_frame"],
      maxMiddleFrames: 0,
      maxReferences: 12,
      references: {
        image: {
          maxCount: 9,
          mimeTypes: ["image/jpeg", "image/png", "image/webp"],
          maxSizeMb: 20,
          minDimension: 300,
          maxDimension: 6000,
          minRatio: 0.4,
          maxRatio: 2.5,
        },
        video: { maxCount: 3, mimeTypes: ["video/mp4", "video/quicktime"], maxSizeMb: 50, ...length },
        audio: { maxCount: 3, mimeTypes: ["audio/mpeg", "audio/wav"], maxSizeMb: 15, ...length },
      },
      supportsAudioOnlyReference: false,
      supportsAdaptiveTextRatio: true,
      supportsLastFrameOnly: false,
      framesRequireAdaptiveRatio: false,
      supportsCertifiedAssets: false,
      draft: null,
      maxPromptCharacters: 15000,
    },
    requestDefaults: { audio: true },
  });
});

test("reference clips and sounds carry the lengths a model takes", async () => {
  const lengths = {};
  for (const { id, capabilities } of await models(LIST)) {
    for (const kind of ["video", "audio"]) {
      const limit = capabilities.references[kind];
      if (!limit) continue;
      const seconds = [limit.minDurationMs, limit.maxDurationMs, limit.maxTotalDurationMs].map((ms) => ms / 1000);
      lengths[id] = { ...lengths[id], [kind]: seconds.join(" ") };
    }
  }
  // 每段最短、每段最长、合计最长，单位是秒。
  const both = (seconds) => ({ video: seconds, audio: seconds });
  assert.deepEqual(lengths, {
    "pixverse-v7": both("3 30 30"),
    happywan: both("2 45 45"),
    "magi-2": both("2 30 30"),
    "seedance-2.0-fast": both("2 15 15"),
  });
});

test("adaptive without a frame, and sound without a picture, only where a model takes them", async () => {
  // 五个形状里没有能单独给声音的，借最后一个的形状补一个。
  const list = await models([...LIST, { ...LIST.at(-1), id: "seedance-2.6" }]);
  const those = (field) => list.filter((model) => model.capabilities[field]).map((model) => model.id);
  assert.deepEqual(those("supportsAdaptiveTextRatio"), ["happywan", "seedance-2.0-fast", "seedance-2.6"]);
  assert.deepEqual(those("supportsAudioOnlyReference"), ["seedance-2.6"]);
});

test("a model that is closed for the moment stays, an image model is left out", async () => {
  const [model] = LIST;
  const closed = { ...model, available: false, availability: { resolutions: { "480p": false } } };
  assert.deepEqual(await models([closed, { id: "an-image-model", type: "image" }]), await models([model]));
});

test("a list that cannot be read is an error, so the app keeps the one it has", async () => {
  for (const [answer, code] of [
    [() => [502, "<html>"], "unavailable"],
    [() => [429, refused("rate_limit_exceeded")], "unavailable"],
    [() => [404, "Not found"], "configuration_required"],
    [() => [200, "<html>"], "configuration_required"],
    [() => [200, { models: [] }], "configuration_required"],
  ]) {
    await assert.rejects(provider.listModels(host(answer).context), {
      code,
      message: /^https:\/\/loopling\.ai\/v1\/models 没有返回模型清单（HTTP \d+）。$/,
    });
  }
  await assert.rejects(provider.listModels(host(lost).context), { message: "timeout" });
});

test("the list needs no key, and the address may be empty, end in a slash or already hold /v1", async () => {
  for (const [settings, url] of [
    [{}, "https://loopling.ai/v1/models"],
    [{ apiBase: "" }, "https://loopling.ai/v1/models"],
    [{ apiBase: "https://proxy.example/" }, "https://proxy.example/v1/models"],
    [{ apiBase: " https://proxy.example/loopling/v1/ " }, "https://proxy.example/loopling/v1/models"],
  ]) {
    const { context, sent } = host(() => [200, { data: [] }], settings);
    await provider.listModels(context);
    assert.deepEqual(json(sent), [{ method: "GET", url, headers: {}, timeoutMs: 20_000 }]);
  }
});

test("a shot from its first and last frame", async () => {
  const { context, sent } = loopling(() => [202, { id: "vgen_1", status: "queued" }]);
  const input = shot({ mode: "first_last_frame" }, ["last_frame", "file_2"], ["first_frame", "file_1"]);
  assert.deepEqual(json(await provider.video.submit(input, context)), { status: "submitted", remoteTaskId: "vgen_1" });
  assert.deepEqual(json(sent), [
    {
      method: "GET",
      url: "https://loopling.ai/v1/me",
      headers: { Authorization: "Bearer lpl_test" },
      timeoutMs: 20_000,
    },
    {
      method: "POST",
      url: "https://loopling.ai/v1/video/generations",
      headers: {
        Authorization: "Bearer lpl_test",
        "Content-Type": "application/json",
        "Idempotency-Key": "gen_ABCDEF123456",
      },
      body: {
        model: "happywan",
        prompt: "雨夜，她推开门。",
        resolution: "480p",
        aspect_ratio: "9:16",
        duration: 2,
        generate_audio: true,
        first_frame_url: "file_1",
        last_frame_url: "file_2",
        metadata: { client: "reveric" },
      },
      timeoutMs: 60_000,
    },
  ]);
});

test("characters, a clip and a voice as references keep their order", async () => {
  const { context, sent } = loopling(() => [202, { id: "vgen_1" }]);
  await provider.video.submit(
    shot(
      { mode: "reference", prompt: "图片1 中的角色使用 音频1 的音色。", audio: false },
      ["reference_image", "file_1"],
      ["reference_audio", "file_4"],
      ["reference_image", "file_2"],
      ["reference_video", "file_3"],
    ),
    context,
  );
  const { prompt, generate_audio, reference_image_urls, reference_video_urls, reference_audio_urls, ...rest } = sent[1].body;
  assert.equal(prompt, "图片1 中的角色使用 音频1 的音色。");
  assert.equal(generate_audio, false);
  assert.deepEqual(reference_image_urls, ["file_1", "file_2"]);
  assert.deepEqual(reference_video_urls, ["file_3"]);
  assert.deepEqual(reference_audio_urls, ["file_4"]);
  assert.deepEqual(Object.keys(rest), ["model", "resolution", "aspect_ratio", "duration", "metadata"]);
});

test("Muse Video 2 gets the names it knows, and no sound field when there is no switch", async () => {
  const { context, sent } = loopling(() => [202, { id: "vgen_1" }]);
  const prompt = "图片1 的角色走进 图片12 的房间。";
  await provider.video.submit(
    shot({ modelId: "muse-video-2", mode: "reference", prompt, audio: undefined }, ["reference_image", "file_1"]),
    context,
  );
  assert.equal(sent[1].body.prompt, "@Image1 的角色走进 @Image12 的房间。");
  assert.equal("generate_audio" in sent[1].body, false);
});

test("a repeat after a lost answer is the same clip", async () => {
  const clips = new Map();
  const { context, sent } = loopling(({ headers }) => {
    const key = headers["Idempotency-Key"];
    if (clips.has(key)) return [202, { id: clips.get(key), status: "queued" }];
    clips.set(key, `vgen_${clips.size + 1}`);
    return lost(); // 订单进去了，回答丢了。
  });
  assert.equal((await provider.video.submit(shot(), context)).remoteTaskId, "vgen_1");
  assert.equal(sent.length, 3);
  assert.deepEqual(json(sent[2]), json(sent[1]));
  assert.equal(clips.size, 1);
});

test("when it is not certain that nothing was ordered, the person is told so", async () => {
  const twice = (answer) => [answer, answer];
  for (const [first, second] of [
    twice(lost),
    twice(() => [409, refused("idempotency_conflict")]),
    twice(() => [500, refused("internal_error")]),
    twice(() => [504, "<html>"]),
    // 用户自己的代理用 JSON 说超时，订单可能已经转给 loopling。
    twice(() => [502, refused("bad_response_status_code", "bad response status code 502")]),
    twice(() => [524, { error: { message: "A timeout occurred" } }]),
    twice(() => [408, { error: { message: "Request timed out" } }]),
    twice(() => [200, { error: { message: "upstream error: timeout" } }]),
    twice(() => [404, { error: "Not Found" }]),
    // 第一次没收到回答，第二次在认出重复的键之前就被拒。
    [lost, () => [401, refused("invalid_api_key")]],
    [lost, () => [404, refused("external_api_disabled")]],
    [lost, () => [429, refused("rate_limit_exceeded")]],
    [lost, () => [503, refused("rate_limiter_unavailable")]],
  ]) {
    const answers = [first, second];
    const { context, sent } = loopling(() => answers.shift()());
    await assert.rejects(provider.video.submit(shot(), context), {
      code: "submission_unknown",
      message:
        "没有收到 loopling 的确认，这条可能已经开始生成。请先到 https://loopling.ai/developers/usage?lang=zh 看有没有这条，再决定要不要重新提交。",
    });
    assert.equal(sent.length, 3);
  }
});

test("a refusal is final, says why and keeps the API's own words", async () => {
  for (const [status, name, code, words] of [
    [400, "unsupported_resolution", "invalid_request", "loopling 没有接受这次请求"],
    [413, "payload_too_large", "invalid_request", "loopling 没有接受这次请求"],
    [401, "invalid_api_key", "authentication", "loopling 不认识这个 API Key"],
    [402, "insufficient_ink", "rejected", "loopling 账户余额不够"],
    [402, "key_ink_limit_reached", "rejected", "这个 API Key 的消费上限到了"],
    [403, "tier_gated", "rejected", "loopling 账户要先充值，才能生成视频"],
    [404, "model_not_found", "rejected", "loopling 没有接受这次请求"],
    [422, "content_rejected", "invalid_request", "没有通过内容审核"],
    [429, "rate_limit_exceeded", "rate_limited", "请求太频繁，请等一分钟再试"],
    [429, "concurrency_limit", "rate_limited", "同时生成的视频太多，请等前面的完成后再试"],
    [502, "provider_error", "rejected", "loopling 没有接受这次请求"],
    [503, "provider_unavailable", "rejected", "这个模型或分辨率暂时接不了单，请稍后再试"],
    [503, "rate_limiter_unavailable", "rejected", "loopling 没有接受这次请求"],
  ]) {
    const { context, sent } = loopling(() => [status, refused(name, "Needs $0.90.")]);
    await assert.rejects(provider.video.submit(shot(), context), { code, message: `${words}：Needs $0.90.` });
    assert.equal(sent.length, 2);
  }
});

test("nothing is ordered when the account cannot be read", async () => {
  for (const [answer, code, message] of [
    [lost, "rejected", "没有提交：连不上 loopling，请检查网络和 API 地址。"],
    [
      () => [401, refused("invalid_api_key", "It is revoked.")],
      "authentication",
      "没有提交。loopling 不认识这个 API Key：It is revoked.",
    ],
    [() => [200, "<html>"], "rejected", "没有提交。loopling 没有正常回答（HTTP 200），请检查 API 地址，或稍后再试。"],
  ]) {
    const { context, sent } = host(answer);
    await assert.rejects(provider.video.submit(shot(), context), { code, message });
    assert.equal(sent.length, 1);
  }
});

test("a file that was not uploaded is not ordered with", async () => {
  const { context, sent } = loopling();
  const input = { ...shot({ mode: "reference" }), references: [{ role: "reference_image", source: { kind: "file" } }] };
  await assert.rejects(provider.video.submit(input, context), { code: "invalid_request" });
  assert.equal(sent.length, 0);
});

test("a file is uploaded as it is, and its id is the reference", async () => {
  const { context, sent } = host(() => [201, { id: "file_1", expires_at: null }]);
  assert.deepEqual(json(await provider.uploadReference({ file: { handle: "h1" } }, context)), { ref: "file_1" });
  assert.deepEqual(json(sent), [
    {
      method: "POST",
      handle: "h1",
      kind: "multipart",
      url: "https://loopling.ai/v1/files",
      headers: { Authorization: "Bearer lpl_test" },
      fields: {},
      fileField: "file",
    },
  ]);
});

test("an upload that is refused says why", async () => {
  const { context } = host(() => [413, refused("payload_too_large", "It is 24 MiB.")]);
  await assert.rejects(provider.uploadReference({ file: { handle: "h1" } }, context), {
    code: "invalid_request",
    message: "loopling 没有接受这次请求：It is 24 MiB.",
  });
});

test("the states of a clip", async () => {
  const url = "https://media.loopling.ai/clip.mp4";
  const failed = (reason) => ({ status: "failed", error: { code: "a_code", reason, message: "Nothing was charged." } });
  const says = (words) => ({ status: "failed", error: { code: "a_code", message: `${words}：Nothing was charged.` } });
  for (const [clip, result] of [
    [{ status: "queued" }, { status: "queued" }],
    [{ status: "running", progress: 40 }, { status: "running" }],
    [{ status: "succeeded", video: { url } }, { status: "succeeded", outputs: [{ kind: "url", url }] }],
    [{ status: "succeeded", result_expired: true }, { status: "expired" }],
    [{ status: "cancelled" }, { status: "cancelled" }],
    [{ status: "paused" }, { status: "unknown", reason: "paused" }],
    [failed("content_policy"), says("没有通过内容审核")],
    [failed("copyright"), says("内容涉及版权")],
    [failed("real_person"), says("素材里有真人")],
    [failed("reference_download"), says("参考文件读不出来")],
    [failed("reference_format"), says("参考文件的格式不对")],
    [failed("reference_length"), says("参考文件的长度不合适")],
    [failed("timeout"), says("生成失败")],
  ]) {
    const { context, sent } = host(() => [200, { id: "vgen_1", ...clip }]);
    assert.deepEqual(json(await provider.video.query({ remoteTaskId: "vgen_1" }, context)), result);
    assert.equal(sent[0].url, "https://loopling.ai/v1/video/generations/vgen_1");
    assert.equal(sent[0].headers.Authorization, "Bearer lpl_test");
  }
});

test("a read that fails is not a clip that failed", async () => {
  const query = (answer) => provider.video.query({ remoteTaskId: "vgen_1" }, host(answer).context);
  await assert.rejects(query(lost), { message: "timeout" });
  await assert.rejects(query(() => [502, "<html>"]), { code: "rejected" });
  await assert.rejects(query(() => [401, refused("invalid_api_key")]), { code: "authentication" });
  await assert.rejects(query(() => [404, refused("generation_not_found")]), {
    code: "not_found",
    message: "loopling 找不到这条生成。API Key 是不是换了账户？",
  });
});

test("the connection check names the key and its balance", async () => {
  assert.deepEqual(json(await provider.checkConnection(loopling().context)), { accountLabel: "studio · $12.5" });
  await assert.rejects(provider.checkConnection(host(() => [401, refused("invalid_api_key")]).context), {
    code: "unauthorized",
  });
  await assert.rejects(provider.checkConnection(host(lost).context), { name: "Error", message: "timeout" });
});
