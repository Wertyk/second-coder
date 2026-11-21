import { z } from "zod";

// Hosting forbids dynamic evaluation, including Zod's one-time capability probe.
z.config({ jitless: true });

export { z };
