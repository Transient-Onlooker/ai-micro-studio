import { invoke } from "@tauri-apps/api/core";
import { desktop } from "./bridge";
import {readWeb,connectWeb,changeWeb,disconnectWeb} from "./webLayers";
import { type Layout } from "./layers";

export type LayerSnapshot = {
  channel?: number;
  connected: boolean;
  layout: Layout;
  layer: number;
  epoch: number;
  generation: number;
  message: string;
};
export type HostAction = {id: string; kind: "text" | "agent" | "macro-preview" | "prompt" | "app" | "url" | "command"; value: string};
const offline = (): Promise<never> => Promise.reject(new Error("请在 AI Micro Studio 中连接键盘。"));
export const getLayers = (): Promise<LayerSnapshot> => desktop ? invoke("get_layers") :
  readWeb();
export const connectLayers = (): Promise<LayerSnapshot> => desktop ? invoke("connect_layers") : connectWeb();
export const disconnectLayers = (): Promise<LayerSnapshot> => desktop ? invoke("disconnect_layers") : disconnectWeb().then(readWeb);
export const saveLayers = (layout: Layout, generation: number, channel?:number): Promise<LayerSnapshot> =>
  desktop ? invoke("write_layers", { layout, generation }) : changeWeb({layout,generation,channel});
export const activateLayer = (layer: number, epoch: number, channel?:number): Promise<LayerSnapshot> =>
  desktop ? invoke("select_layer", { layer, epoch }) : changeWeb({layer,epoch,channel});
export const saveLayersFile = (json:string): Promise<boolean> => invoke("export_layers_file", {json});
export const listHostActions = (): Promise<HostAction[]> =>
  desktop ? invoke("list_host_actions") : Promise.resolve([]);
export const saveHostAction = (kind: HostAction["kind"], value: string): Promise<string> =>
  desktop ? invoke("save_host_action", { kind, value }) : offline();
