import { AmbientLight, DirectionalLight } from "three";
import type { Scene } from "three";

export function add_lights(scene: Scene): void {
  const key_light = new DirectionalLight(0xffffff, 2.1);
  key_light.position.set(1, -2, 3);
  const fill_light = new DirectionalLight(0xffffff, 0.7);
  fill_light.position.set(-2, 1, 0.6);
  scene.add(new AmbientLight(0xffffff, 1.7), key_light, fill_light);
}
