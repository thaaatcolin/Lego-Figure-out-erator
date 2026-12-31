import type { JointDefinition } from "./types";

/** A joint in the list of a person. A joint that is off keeps its settings. */
export interface JointChoice extends JointDefinition {
  is_on: boolean;
}

/** Joints for the generator. The bodies of a joint that is off move with the part that carries it. */
export function active_joints(choices: JointChoice[]): JointDefinition[] {
  const kept = choices.flatMap(({ is_on, bodies }, index) => (is_on && bodies.length > 0 ? [index] : []));
  const find_carrier = (index: number): number => (index < 0 || kept.includes(index) ? index : find_carrier(choices[index].parent));
  return kept.map((index) => {
    const { is_on: _, ...joint } = choices[index];
    return {
      ...joint,
      parent: kept.indexOf(find_carrier(joint.parent)),
      bodies: choices.flatMap(({ bodies }, other) => (find_carrier(other) === index ? bodies : [])),
    };
  });
}
