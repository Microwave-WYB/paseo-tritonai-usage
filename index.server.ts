import type { PluginServerContext } from "@getpaseo/plugin/server";
import { discoverTriton, fetchTritonUsage, tritonInput } from "./server/tritonai";

export default function contribute(server: PluginServerContext) {
  server.registerUsageSource({
    id: "tritonai",
    label: "TritonAI",
    providers: ["pi"],
    input: tritonInput,
    discover: discoverTriton,
    fetch: fetchTritonUsage,
  });
  return () => {};
}
