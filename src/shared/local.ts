export interface LocalModel {
  id: string;
  name: string;
  path: string;
  bytes: number;
}
export interface LocalConfig {
  enginePath: string;
  engineVersion?: string;
  context: number;
  gpuLayers: number;
  models: LocalModel[];
}
export interface LocalState extends LocalConfig {
  running?: string;
  busy?: string;
  downloaded: number;
  total?: number;
}
