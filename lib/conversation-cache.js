export const defaultDiskCacheQueueMiB = 16384;

export function conversationCacheOptions(profile) {
  return {
    "conversation-cache-mib": profile.ramCacheMiB,
    "conversation-cache-disk-mib": profile.diskCacheMiB,
    ...(profile.diskCacheMiB > 0
      ? {
          "conversation-cache-disk-queue-mib":
            profile.diskCacheQueueMiB ?? defaultDiskCacheQueueMiB,
        }
      : {}),
  };
}
