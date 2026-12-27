// loopling 的模型清单（GET /v1/models）→ 应用的模型声明。

import type { ProviderModel, ProviderVideoMode, VideoReferenceLimits } from "reveric-plugin-sdk";

type Kind = "image" | "video" | "audio";
interface Seconds {
  min: number;
  max: number;
  total: number;
}

/** 清单里的一个视频模型，只写出这里读的字段。 */
export interface ApiModel {
  id: string;
  label: string;
  type: string;
  constraints: {
    resolutions: string[];
    aspect_ratios: string[];
    duration_seconds: { min: number; max: number };
    references: { total: number; images: number; videos: number; audio: number };
    /** 参考视频和参考声音每段、合计的秒数。Seedance 2.0 和 2.5 没有这一项，见 declare。 */
    reference_seconds?: { video: Seconds; audio: Seconds };
    reference_video_seconds: { max_total: number };
    frames: boolean;
    last_frame?: boolean;
    sound_always: boolean;
    max_prompt_chars: number;
    /** 在这些分辨率上，adaptive 要有首帧才能用。 */
    adaptive_needs_first_frame?: string[];
  };
}

/**
 * 参考文件的共同要求，出处：https://loopling.ai/developers/docs/create-video-generation
 * 图片在那里写的 30 MB 是给链接的，上传接口（POST /v1/files）只收 20 MB。
 */
const FILES: Record<Kind, Omit<VideoReferenceLimits, "maxCount">> = {
  image: {
    mimeTypes: ["image/jpeg", "image/png", "image/webp"],
    maxSizeMb: 20,
    minDimension: 300,
    maxDimension: 6000,
    minRatio: 0.4,
    maxRatio: 2.5,
  },
  video: { mimeTypes: ["video/mp4", "video/quicktime"], maxSizeMb: 50 },
  audio: { mimeTypes: ["audio/mpeg", "audio/wav"], maxSizeMb: 15 },
};

/** 只有这些模型的参考声音可以单独给，其他的要配图片或视频。清单里没有这一项，出处同上。 */
const TAKES_SOUND_ALONE = ["seedance-2.6", "seedance-2.6-flash", "seedance-2.5", "seedance-2.5-flash"];

function limits(kind: Kind, maxCount: number, seconds?: Seconds): Partial<Record<Kind, VideoReferenceLimits>> {
  if (maxCount === 0) return {};
  const length = seconds && {
    minDurationMs: seconds.min * 1000,
    maxDurationMs: seconds.max * 1000,
    maxTotalDurationMs: seconds.total * 1000,
  };
  return { [kind]: { maxCount, ...FILES[kind], ...length } };
}

function declare({ id, label, constraints }: ApiModel): ProviderModel {
  const { duration_seconds: duration, references } = constraints;
  // Seedance 2.0 和 2.5 只给了合计：每段从 2 秒起，一段也可以用满合计。
  const total = constraints.reference_video_seconds.max_total;
  const each = { min: 2, max: total, total };
  const seconds = constraints.reference_seconds ?? { video: each, audio: each };
  const frames = !constraints.frames ? 0 : constraints.last_frame === false ? 1 : 2;
  const modes: ProviderVideoMode[] = ["text"];
  if (frames > 0) modes.push("first_frame");
  if (frames > 1) modes.push("first_last_frame");
  if (references.total > 0) modes.push("reference");
  return {
    kind: "video",
    id,
    name: label,
    capabilities: {
      ratios: constraints.aspect_ratios,
      resolutions: constraints.resolutions,
      durations: Array.from({ length: duration.max - duration.min + 1 }, (_, index) => duration.min + index),
      modes,
      frameRoles: (["first_frame", "last_frame"] as const).slice(0, frames),
      maxMiddleFrames: 0,
      // 应用把首尾帧也算进参考数量。
      maxReferences: Math.max(references.total, frames),
      references: {
        ...limits("image", Math.max(references.images, frames)),
        ...limits("video", references.videos, seconds.video),
        ...limits("audio", references.audio, seconds.audio),
      },
      supportsAudioOnlyReference: TAKES_SOUND_ALONE.includes(id),
      supportsAdaptiveTextRatio:
        constraints.aspect_ratios.includes("adaptive") && !constraints.adaptive_needs_first_frame?.length,
      supportsLastFrameOnly: false,
      framesRequireAdaptiveRatio: false,
      supportsCertifiedAssets: false,
      draft: null,
      maxPromptCharacters: constraints.max_prompt_chars,
    },
    // 总是带声音的模型不给开关。
    ...(constraints.sound_always ? {} : { requestDefaults: { audio: true } }),
  };
}

/** 清单里的都在售。available 和 availability 说的是此刻能不能下单，随时会变，不写进声明。 */
export function videoModels(list: ApiModel[]): ProviderModel[] {
  return list.filter((model) => model.type === "video").map(declare);
}
