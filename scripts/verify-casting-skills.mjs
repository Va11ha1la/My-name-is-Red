import { verifyCastingSkills, CASTING_SKILLS } from "../src/casting/bridge/skills.js";

const result = verifyCastingSkills();
for (const skill of CASTING_SKILLS) {
  console.log(`• ${skill.id.padEnd(8)} ${skill.family.padEnd(6)} ${skill.shape.padEnd(4)} → ${skill.animation}`);
}
if (!result.ok) {
  for (const issue of result.issues) console.error(`✗ ${issue}`);
  process.exit(1);
}
console.log(`✓ ${CASTING_SKILLS.length} casting skills verified`);
