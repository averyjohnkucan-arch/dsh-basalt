# Four concurrent DeepSeek chats on one GPU

Local build 0.7.3-dsh.1214.4. The five 1214 IQ1_M profiles share the same policy. Each loaded model runs at most four foreground calls in total, including subagents. A fifth waits. Separate model IDs require separate residency. Full precision remains at one. No changes to sampling or prompt order.

In lib/service.js a four-slot DeepSeek 4.1 profile with dynamic KV sets DSH_DEEPSEEK_KV_2G=1 for its child process. The native DeepSeek loader limits dynamically mapped KV pages to min(available pool budget, 2048 MiB) after deducting slot buffers on one GPU. This is a ceiling. It does not reserve physical pages, change the 1M per-chat maximum, or limit model weights, scratch space or disk cache. The stock kv-pool numeric option is a floor in tokens and cannot substitute for this patch. Verify the shared KV budget line in engine.log after an upgrade.

Admission first tries to park idle conversations. If two active chats are nearly full, a half-full third waits for room. An incoming prompt longer than all active chats can instead cause preemption to RAM. The engine can pause generation as contexts grow. A prompt too large to fit by itself can be refused. See src/program/serve/session_request_read.cpp, session_swap.cpp and session_pool.cpp. Check current model residency before restarting a harness.
