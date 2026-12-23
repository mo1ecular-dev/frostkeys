import { createRoot } from 'react-dom/client';
import { CandyStripe, Ornament, SantaHat, SnowCap, StringLights } from '../../src/renderer/christmas';
import '../../src/renderer/christmas/tokens.css';
import { createScene, type GlassRect } from '../../src/renderer/scene';

const margin = 28;
const panels: GlassRect[] = [
  { x: margin, y: 72, w: innerWidth - 2 * margin, h: innerHeight - 250, r: 56, shade: 0.55 },
  { x: margin, y: innerHeight - 150, w: 185, h: 114, r: 57, caustic: 1 },
  { x: margin + 210, y: innerHeight - 150, w: 420, h: 114, r: 40 },
];

const scene = createScene(document.querySelector<HTMLCanvasElement>('#scene')!);
scene.setTheme('christmas');
scene.setMotion(false);
scene.setGlass(panels);
Object.assign(window, { scene, frameCount: 1 });

createRoot(document.querySelector('#root')!).render(
  <>
    <div style={{ inset: 0 }}><StringLights /></div>
    <div className="text" style={{ left: 26, top: 14, fontSize: 15 }}>
      <span style={{ position: 'absolute', left: 14, top: -10, rotate: '14deg' }}><SantaHat size={18} /></span>
      <span style={{ marginLeft: 33 }}>Frostkey</span>
    </div>
    <div className="text" style={{ right: 26, top: 14, fontSize: 13.5 }}>Christmas</div>
    {panels.map((g, i) => (
      <div key={i} style={{ left: g.x, top: g.y, width: g.w, height: g.h }}>
        <SnowCap radius={g.r} seed={i + 3} thickness={i ? 11 : 14} />
      </div>
    ))}
    <div style={{ left: margin + 15, top: innerHeight - 135 }}><Ornament size={84} /></div>
    <div style={{ left: 80, top: 160, display: 'flex', gap: 24, alignItems: 'center' }}>
      <SantaHat size={18} /><SantaHat size={28} /><SantaHat size={120} />
      <Ornament size={44} /><Ornament size={58} /><Ornament size={150} /><Ornament size={90} color="gold" /><Ornament size={90} color="green" />
      <span style={{ position: 'relative', width: 220, height: 10, borderRadius: 5 }}><CandyStripe moving /></span>
      <span style={{ position: 'relative', width: 120, height: 24, borderRadius: 12 }}><CandyStripe /></span>
    </div>
  </>,
);
