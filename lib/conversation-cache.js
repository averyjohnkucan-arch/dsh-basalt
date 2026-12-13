export const defaultDiskCacheQueueMiB = 16384;

// Custom benchmark profiles supply native engine options. Inherit only the
// queue ceiling, never the saved profile's disk budget or cache directory.
export function withWriteQueue(options, profile) {
  // Match serve.config.config_name. Keep explicit native options untouched,
  // including zero, and use the last disk budget just as the server does.
  // Python str.strip includes the four information separators and NEL.
  const edges =
    /^[\p{White_Space}\u001c-\u001f]+|[\p{White_Space}\u001c-\u001f]+$/gu;
  let disk = 0;
  for (const [key, value] of Object.entries(options)) {
    const name = key
      .replace(edges, "")
      .toLowerCase()
      .replaceAll("_", "-")
      .replace(/^--/, "");
    if (name === "conversation-cache-disk-queue-mib") return options;
    if (name === "conversation-cache-disk-mib") disk = value;
  }
  if (!(disk > 0)) return options;
  return {
    ...options,
    "conversation-cache-disk-queue-mib":
      profile.diskCacheQueueMiB ?? defaultDiskCacheQueueMiB,
  };
}

export function conversationCacheOptions(profile) {
  return withWriteQueue(
    {
      "conversation-cache-mib": profile.ramCacheMiB,
      "conversation-cache-disk-mib": profile.diskCacheMiB,
    },
    profile,
  );
}
