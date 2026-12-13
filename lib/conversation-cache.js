export const defaultDiskCacheQueueMiB = 16384;

// Custom benchmark profiles supply native engine options. Inherit only the
// queue ceiling, never the saved profile's disk budget or cache directory.
export function withWriteQueue(options, profile) {
  if (!(options["conversation-cache-disk-mib"] > 0)) return options;
  return {
    ...options,
    "conversation-cache-disk-queue-mib":
      options["conversation-cache-disk-queue-mib"] ??
      profile.diskCacheQueueMiB ??
      defaultDiskCacheQueueMiB,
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
