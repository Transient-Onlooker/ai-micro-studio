import type {Scenario} from "./simulator";
export const scenes = {
  idle: ["空闲", "#9297a5"], running: ["运行中", "#398aff"], approval: ["待审批", "#f2a423"],
  done: ["已完成", "#1db580"], error: ["出错", "#ed5e68"],
} as const;
export const sceneKeys = Object.keys(scenes) as Scenario[];

// 仅用于模拟切层反馈，正式时长待实机确认。
export const layerFlashMs = 550;
