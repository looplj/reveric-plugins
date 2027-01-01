import type { PluginSetup } from "reveric-plugin-sdk";
import { provider } from "./provider";

export function apply(setup: PluginSetup): void {
  setup.provider.register(provider);
}
