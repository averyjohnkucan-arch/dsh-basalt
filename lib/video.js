import { existsSync } from "node:fs";
import { delimiter, extname, join } from "node:path";

/**
 * Basalt architectures whose native vision tower and chat dialect support
 * temporal video input (`video_url` / `input_video`).
 *
 * Explicitly excludes image-only or text-only architectures such as
 * `deepseek41`, `hy4flash`, `inkling2`, `ernie55`, `gemma4`, `glm5next`,
 * and `mistral5`.
 */
export const NATIVE_VIDEO_ARCHITECTURES = new Set([
  "museglimmer",
  "qwen4exp",
  "qwen4-35b-a3b",
  "qwen35",
  "qwen35moe",
]);

export const NATIVE_VIDEO_LIMITS = {
  museglimmer: { defaultFps: 2, maxFrames: 600, maxBytes: 1024 ** 3 },
  qwen4exp: { defaultFps: 2, maxFrames: 768, maxBytes: 1024 ** 3 },
  "qwen4-35b-a3b": { defaultFps: 2, maxFrames: 768, maxBytes: 1024 ** 3 },
  qwen35: { defaultFps: 2, maxFrames: 768, maxBytes: 1024 ** 3 },
  qwen35moe: { defaultFps: 2, maxFrames: 768, maxBytes: 1024 ** 3 },
};

const FFMPEG_LIB_PAIRS = [
  ["libavformat.so.62", "libavcodec.so.62"],
  ["libavformat.so.61", "libavcodec.so.61"],
  ["libavformat.so.60", "libavcodec.so.60"],
];

const LINUX_LIB_DIRS = [
  "/usr/lib/x86_64-linux-gnu",
  "/usr/lib/aarch64-linux-gnu",
  "/usr/lib64",
  "/usr/lib",
  "/usr/local/lib",
];

let cachedHasFfmpegLibs;

/**
 * Detect whether FFmpeg 6–9 shared libraries (required by Basalt's native
 * video decoder) exist on this host. Cached per-process.
 */
export function hasHostFfmpegVideoLibs() {
  if (cachedHasFfmpegLibs !== undefined) return cachedHasFfmpegLibs;
  if (process.platform !== "linux") {
    cachedHasFfmpegLibs = false;
    return cachedHasFfmpegLibs;
  }
  const extraDirs = (process.env.LD_LIBRARY_PATH || "")
    .split(delimiter)
    .filter(Boolean);
  const dirs = [...new Set([...extraDirs, ...LINUX_LIB_DIRS])];
  for (const [avformat, avcodec] of FFMPEG_LIB_PAIRS) {
    const hasFormat = dirs.some((dir) => existsSync(join(dir, avformat)));
    const hasCodec = dirs.some((dir) => existsSync(join(dir, avcodec)));
    if (hasFormat && hasCodec) {
      cachedHasFfmpegLibs = true;
      return true;
    }
  }
  cachedHasFfmpegLibs = false;
  return false;
}

/**
 * Describe whether a saved Basalt profile supports native GPU video input.
 */
export function describeNativeVideo(profile, { state, hasFfmpegLibs } = {}) {
  const architecture = profile?.model?.architecture || null;
  if (!profile) {
    return {
      supported: false,
      architecture: null,
      reason: "Basalt profile not found",
    };
  }
  if (!profile.vision || profile.model?.vision === false) {
    return {
      supported: false,
      architecture,
      reason: "Vision is disabled or unavailable on this profile",
    };
  }
  if (!architecture || !NATIVE_VIDEO_ARCHITECTURES.has(architecture)) {
    return {
      supported: false,
      architecture,
      reason: `Model architecture "${architecture || "unknown"}" does not support native video input`,
    };
  }
  if (state?.videoSupported === false) {
    return {
      supported: false,
      architecture,
      reason:
        "Running Basalt server reported native video unavailable (/props modalities.video=false)",
    };
  }
  if (state?.videoSupported !== true) {
    const libsPresent =
      typeof hasFfmpegLibs === "boolean"
        ? hasFfmpegLibs
        : hasHostFfmpegVideoLibs();
    if (!libsPresent) {
      return {
        supported: false,
        architecture,
        reason:
          "FFmpeg 6–9 shared libraries (libavformat/libavcodec) were not found on this host",
      };
    }
  }
  const limits = NATIVE_VIDEO_LIMITS[architecture] || {
    defaultFps: 2,
    maxFrames: 600,
    maxBytes: 1024 ** 3,
  };
  return {
    supported: true,
    architecture,
    defaultFps: limits.defaultFps,
    maxFrames: limits.maxFrames,
    maxBytes: limits.maxBytes,
    supportsTimestampOffset: true,
    supportsAudio: false,
    encoder: "basalt-native-gpu",
  };
}

const VIDEO_MIME_BY_EXT = {
  ".mp4": "video/mp4",
  ".m4v": "video/mp4",
  ".mov": "video/quicktime",
  ".mkv": "video/x-matroska",
  ".webm": "video/webm",
  ".avi": "video/x-msvideo",
  ".mpeg": "video/mpeg",
  ".mpg": "video/mpeg",
  ".ts": "video/mp2t",
  ".flv": "video/x-flv",
  ".wmv": "video/x-ms-wmv",
  ".mxf": "application/mxf",
  ".ogg": "video/ogg",
};

function inferVideoMimeType(descriptor, fileRef) {
  if (
    typeof descriptor?.mime_type === "string" &&
    descriptor.mime_type.startsWith("video/")
  ) {
    return descriptor.mime_type;
  }
  if (
    typeof fileRef?.mediaType === "string" &&
    fileRef.mediaType.startsWith("video/")
  ) {
    return fileRef.mediaType;
  }
  const ext = extname(
    descriptor?.filename || fileRef?.name || "",
  ).toLowerCase();
  return VIDEO_MIME_BY_EXT[ext] || "video/mp4";
}

const SHA256_ATTACHMENT_RE = /^sha256:([a-f0-9]{64})$/;

function hasProjectedFileHandle(
  contentBlocks,
  jsonBlockIndex,
  attachmentId,
  filename,
) {
  const match = SHA256_ATTACHMENT_RE.exec(attachmentId);
  if (!match) return false;
  const digestTag = `sha256:${match[1].slice(0, 8)}`;
  const quotedName =
    typeof filename === "string" && filename.length > 0
      ? JSON.stringify(filename)
      : null;
  for (let i = 0; i < contentBlocks.length; i++) {
    if (i === jsonBlockIndex) continue;
    const block = contentBlocks[i];
    if (block?.type !== "text" || typeof block.text !== "string") continue;
    if (!block.text.startsWith("[File ")) continue;
    if (!block.text.includes(digestTag)) continue;
    if (quotedName && !block.text.includes(quotedName)) continue;
    return true;
  }
  return false;
}

function collectOptInDescriptors(contentBlocks) {
  const descriptors = [];
  for (let i = 0; i < contentBlocks.length; i++) {
    const block = contentBlocks[i];
    if (block?.type !== "text" || typeof block.text !== "string") continue;
    const trimmed = block.text.trim();
    if (!trimmed.startsWith("{")) continue;
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (!parsed || typeof parsed !== "object") continue;
    const raw =
      parsed.result?.native_video !== undefined
        ? parsed.result.native_video
        : parsed.native_video;
    if (!raw) continue;
    const list = Array.isArray(raw) ? raw : [raw];
    for (const item of list) {
      if (
        item &&
        typeof item === "object" &&
        typeof item.attachment_id === "string" &&
        item.attachment_id.length > 0
      ) {
        descriptors.push({ descriptor: item, blockIndex: i });
      }
    }
  }
  return descriptors;
}

function sanitizeVideoOptions(descriptor, maxFramesCap) {
  const out = {};
  if (
    typeof descriptor.fps === "number" &&
    Number.isFinite(descriptor.fps) &&
    descriptor.fps > 0 &&
    descriptor.fps <= 60
  ) {
    out.fps = descriptor.fps;
  }
  if (
    typeof descriptor.max_frames === "number" &&
    Number.isInteger(descriptor.max_frames) &&
    descriptor.max_frames >= 4
  ) {
    out.max_frames = Math.min(descriptor.max_frames, maxFramesCap);
  }
  if (
    typeof descriptor.timestamp_offset === "number" &&
    Number.isFinite(descriptor.timestamp_offset) &&
    descriptor.timestamp_offset > 0
  ) {
    out.timestamp_offset = descriptor.timestamp_offset;
  }
  return out;
}

async function resolveVideoUrl(
  fileRef,
  descriptor,
  attachments,
  maxDataUrlBytes,
  { verifyHostPathExists = false } = {},
) {
  let hostPath;
  try {
    hostPath = attachments?.fileHostPath?.(fileRef);
  } catch {
    hostPath = undefined;
  }
  if (typeof hostPath === "string" && hostPath.length > 0) {
    if (!verifyHostPathExists || existsSync(hostPath)) {
      return hostPath;
    }
    return null;
  }
  if (typeof attachments?.readFileStream === "function") {
    const chunks = [];
    let total = 0;
    try {
      for await (const chunk of attachments.readFileStream(fileRef)) {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        total += buf.length;
        if (total > maxDataUrlBytes) {
          return null;
        }
        chunks.push(buf);
      }
    } catch {
      return null;
    }
    const mime = inferVideoMimeType(descriptor, fileRef);
    return `data:${mime};base64,${Buffer.concat(chunks).toString("base64")}`;
  }
  return null;
}

/**
 * Inspect DSH messages before PiAiAdapter builds the wire payload, extracting
 * verified native video references strictly from `role === "tool"` messages
 * that contain a JSON `native_video` opt-in descriptor paired with EITHER:
 * - a real DSH FileBlock with matching `attachmentId`, OR
 * - a separate DSH `projectFilesToText()` handle block (`[File ...]`) whose
 *   digest matches `attachment_id` AND whose resolved `fileHostPath` exists.
 */
export async function extractToolNativeVideos(
  messages,
  attachments,
  { maxDataUrlBytes = 64 * 1024 * 1024, maxFramesCap = 768 } = {},
) {
  const byToolCallId = new Map();
  if (!Array.isArray(messages) || !attachments) return byToolCallId;

  for (const msg of messages) {
    if (
      msg?.role !== "tool" ||
      typeof msg.toolCallId !== "string" ||
      !msg.toolCallId ||
      !Array.isArray(msg.content)
    ) {
      continue;
    }
    const fileBlocks = new Map();
    for (const block of msg.content) {
      if (block?.type === "file" && block.attachment?.attachmentId) {
        fileBlocks.set(block.attachment.attachmentId, block.attachment);
      }
    }

    const descriptors = collectOptInDescriptors(msg.content);
    if (descriptors.length === 0) continue;

    const resolved = [];
    const seen = new Set();
    for (const { descriptor, blockIndex } of descriptors) {
      const id = descriptor.attachment_id;
      if (seen.has(id)) continue;
      let fileRef = fileBlocks.get(id);
      let verifyHostPathExists = false;
      if (!fileRef) {
        if (
          !hasProjectedFileHandle(
            msg.content,
            blockIndex,
            id,
            descriptor.filename,
          )
        ) {
          continue;
        }
        fileRef = {
          attachmentId: id,
          name:
            typeof descriptor.filename === "string" &&
            descriptor.filename.length > 0
              ? descriptor.filename
              : "clip.mp4",
          ...(typeof descriptor.mime_type === "string"
            ? { mediaType: descriptor.mime_type }
            : {}),
        };
        verifyHostPathExists = true;
      }
      seen.add(id);
      const url = await resolveVideoUrl(
        fileRef,
        descriptor,
        attachments,
        maxDataUrlBytes,
        { verifyHostPathExists },
      );
      if (!url) continue;
      resolved.push({
        url,
        ...sanitizeVideoOptions(descriptor, maxFramesCap),
      });
    }
    if (resolved.length > 0) {
      byToolCallId.set(msg.toolCallId, resolved);
    }
  }
  return byToolCallId;
}

/**
 * Pure wire-payload transform that attaches OpenAI `video_url` parts onto
 * matching `role: "tool"` messages right before POSTing to Basalt.
 */
export function injectNativeVideoParts(payload, toolCallVideos) {
  if (
    !payload ||
    !Array.isArray(payload.messages) ||
    !toolCallVideos ||
    toolCallVideos.size === 0
  ) {
    return payload;
  }
  let changed = false;
  const messages = payload.messages.map((msg) => {
    if (msg?.role !== "tool" || !toolCallVideos.has(msg.tool_call_id)) {
      return msg;
    }
    const videos = toolCallVideos.get(msg.tool_call_id);
    if (!videos || videos.length === 0) return msg;
    changed = true;
    const baseParts = Array.isArray(msg.content)
      ? [...msg.content]
      : typeof msg.content === "string" && msg.content.length > 0
        ? [{ type: "text", text: msg.content }]
        : [];
    const videoParts = videos.map((v) => ({
      type: "video_url",
      video_url: {
        url: v.url,
        ...(v.fps !== undefined ? { fps: v.fps } : {}),
        ...(v.max_frames !== undefined ? { max_frames: v.max_frames } : {}),
        ...(v.timestamp_offset !== undefined && v.timestamp_offset > 0
          ? { timestamp_offset: v.timestamp_offset }
          : {}),
      },
    }));
    return {
      ...msg,
      content: [...baseParts, ...videoParts],
    };
  });
  return changed ? { ...payload, messages } : payload;
}
