import type { QaStage, Trade } from '@aghora/shared';
import { eq } from 'drizzle-orm';
import type { Tx } from '../db/client.js';
import { qaTemplateItems, qaTemplates } from '../db/schema/quality.js';

type Check = { text: string; critical?: boolean; hint?: string };
interface StarterTemplate {
  code: string;
  name: string;
  stage: QaStage;
  description: string;
  /** Pass 12, 3.10: the trade it checks; null for the whole-house check. */
  trade: Trade | null;
  items: Check[];
}

/**
 * Stage checklists for Indian residential work (independent houses and low-rise flats).
 * Figures follow common practice and IS 456 / IS 2212 / IS 1661; where the drawing or the
 * structural engineer says otherwise, the drawing wins, which each hint says.
 */
export const STARTER_TEMPLATES: readonly StarterTemplate[] = [
  {
    code: 'EXC',
    trade: 'earthwork',
    name: 'Excavation',
    stage: 'excavation',
    description: 'Before PCC is laid in footing pits or trenches.',
    items: [
      { text: 'Centre lines and grid marked from the approved drawing and checked from two reference points', critical: true },
      { text: 'Founding depth reached as per drawing', critical: true, hint: 'Check with level instrument against the site benchmark' },
      { text: 'Pit size gives working space for formwork on every side', hint: 'Usually 300 mm clear beyond the footing' },
      { text: 'Bottom levelled, rammed and free of loose soil, roots and standing water', critical: true },
      { text: 'Soil seen matches the soil report; any soft or filled pocket reported to the engineer' },
      { text: 'Sides deeper than 1.5 m shored or cut back to a safe slope' },
      { text: 'Excavated earth stacked at least 1 m back from the edge' },
      { text: 'Dewatering arranged where ground water is met' },
    ],
  },
  {
    code: 'PCC',
    trade: 'pcc',
    name: 'PCC bed',
    stage: 'pcc',
    description: 'Plain cement concrete bed under footings, plinth or flooring.',
    items: [
      { text: 'Mix as specified (e.g. M10 / 1:4:8), batched by measuring box, not by head pan', critical: true },
      { text: 'Thickness as per drawing, checked at four points', critical: true },
      { text: 'Top surface level and true to line' },
      { text: 'Aggregate of the specified size; sand free of silt and clay' },
      { text: 'Concrete compacted, no honeycombing or loose edges' },
      { text: 'Curing started within 24 hours and kept up for at least 7 days' },
    ],
  },
  {
    code: 'RCC-FTG',
    trade: 'rcc',
    name: 'RCC footing with bar bending check',
    stage: 'rcc_footing',
    description: 'Before and during the footing pour. Check the steel against the bar bending schedule (BBS).',
    items: [
      { text: 'Bottom mesh: bar diameter, number and spacing as per BBS', critical: true, hint: 'Count bars; measure spacing at three places' },
      { text: 'Clear cover to the bottom with cover blocks (footings usually 50 mm)', critical: true, hint: 'As per drawing' },
      { text: 'Column starter bars in position, plumb and tied with stirrups', critical: true },
      { text: 'Laps and development lengths as per drawing, not all at one section' },
      { text: 'Formwork to size, line and level; joints tight and oiled' },
      { text: 'Concrete grade as designed; slump checked and cube samples taken', critical: true },
      { text: 'Concrete compacted with needle vibrator, no segregation' },
      { text: 'Curing for at least 7 days (10 days with PPC or in hot weather)' },
    ],
  },
  {
    code: 'RCC-COL',
    trade: 'rcc',
    name: 'RCC column',
    stage: 'rcc_column',
    description: 'Column steel, shuttering and pour, floor by floor.',
    items: [
      { text: 'Column position and orientation checked from grid lines', critical: true },
      { text: 'Main bars: diameter and number as per BBS; laps in the middle half of the height', critical: true },
      { text: 'Ties: diameter and spacing as per drawing, closer at the ends, 135° hooks', critical: true },
      { text: 'Clear cover with cover blocks (columns usually 40 mm)', hint: 'As per drawing' },
      { text: 'Shuttering plumb on two faces (plumb bob) and braced' },
      { text: 'Concrete placed without a free fall above 1.5 m and vibrated in layers' },
      { text: 'Cube samples taken and recorded' },
      { text: 'Shuttering kept at least 24 hours; wet hessian curing for 7 days' },
    ],
  },
  {
    code: 'RCC-SLAB',
    trade: 'rcc',
    name: 'RCC beam & slab with bar bending check',
    stage: 'rcc_slab',
    description: 'Check before the slab pour is allowed to start.',
    items: [
      { text: 'Shuttering level, props firm and closely spaced, joints sealed', critical: true },
      { text: 'Beam bars: diameter, number, extra top bars at supports as per BBS', critical: true },
      { text: 'Stirrups: diameter and spacing, closer near supports, 135° hooks', critical: true },
      { text: 'Slab main and distribution bars: diameter and spacing as per BBS; chairs under the top steel', critical: true },
      { text: 'Clear cover with cover blocks (beam about 25 mm, slab about 20 mm)', hint: 'As per drawing' },
      { text: 'Electrical conduits and fan boxes placed and tied before the pour' },
      { text: 'Plumbing sleeves and openings fixed as per drawing' },
      { text: 'Concrete grade, slump and cube samples recorded', critical: true },
      { text: 'Pour continuous; construction joints only where the engineer allows' },
      { text: 'Ponding or wet curing for at least 7 days; props left as per de-shuttering schedule' },
    ],
  },
  {
    code: 'BRICK',
    trade: 'brickwork',
    name: 'Brickwork',
    stage: 'brickwork',
    description: 'Walls in burnt clay or fly ash bricks (IS 2212).',
    items: [
      { text: 'Bricks of the specified class, soaked before use' },
      { text: 'Mortar mix as specified (e.g. 1:6 for 230 mm walls, 1:4 for 115 mm), measured', critical: true },
      { text: 'Courses level and wall plumb; checked with spirit level and plumb bob', critical: true },
      { text: 'Joints about 10 mm, fully filled, vertical joints staggered' },
      { text: 'Half-brick walls tied with RCC band or reinforcement at the specified height' },
      { text: 'Lintels over openings with enough bearing on each side' },
      { text: 'No more than about 1 m height laid in a day; curing for 7 days' },
    ],
  },
  {
    code: 'PLASTER',
    trade: 'plaster',
    name: 'Plaster',
    stage: 'plaster',
    description: 'Internal and external cement plaster (IS 1661).',
    items: [
      { text: 'Wall cleaned and wetted; chicken mesh over RCC-brick joints and chases', critical: true },
      { text: 'Mortar mix as specified for ceiling, internal and external faces' },
      { text: 'Thickness as specified (internal about 12 mm, external in two coats)' },
      { text: 'Surface true: no gap above 3 mm under a 2 m straight edge', critical: true },
      { text: 'Corners and edges straight and sharp' },
      { text: 'Curing for at least 7 days' },
    ],
  },
  {
    code: 'PLUMB-PT',
    trade: 'plumbing',
    name: 'Plumbing pressure test',
    stage: 'plumbing',
    description: 'Concealed water lines before they are covered by plaster or flooring.',
    items: [
      { text: 'Pipe material, class and sizes as per drawing (CPVC / UPVC / GI)' },
      { text: 'All joints made and visible before concealing' },
      { text: 'Hydraulic test at 1.5 times the working pressure (or as specified), held for 30 minutes', critical: true, hint: 'Record gauge reading at start and end' },
      { text: 'No leak or pressure drop at any joint, valve or fitting', critical: true },
      { text: 'Drain lines laid to slope; floor traps with water seal in place' },
      { text: 'Pipes clamped; sleeves where they pass walls and slabs' },
    ],
  },
  {
    code: 'ELEC',
    trade: 'electrical',
    name: 'Electrical conduit and wiring',
    stage: 'electrical',
    description: 'Before plaster (conduits) and before handover (wiring tests).',
    items: [
      { text: 'Conduits and boxes as per layout; ISI-marked conduit, no sharp bends' },
      { text: 'Wire sizes per circuit as per drawing (lights, power, AC and geyser circuits); ISI-marked wire', critical: true },
      { text: 'Phase, neutral and earth colours followed throughout' },
      { text: 'Insulation resistance (megger) test done and recorded', critical: true },
      { text: 'Earth pit made; earth resistance measured within the specified limit', critical: true },
      { text: 'MCB per circuit and RCCB in the distribution board; board labelled' },
      { text: 'Switch boards at the specified heights; socket polarity checked' },
    ],
  },
  {
    code: 'WPF',
    trade: 'waterproofing',
    name: 'Waterproofing',
    stage: 'waterproofing',
    description: 'Bathrooms, balconies, terrace and water tanks.',
    items: [
      { text: 'Surface cleaned, cracks filled, and wetted as the system needs' },
      { text: 'Fillet (coving) at every wall-floor joint', critical: true },
      { text: 'Membrane or coating applied in the specified coats and thickness', critical: true },
      { text: 'Turned up the walls to the specified height' },
      { text: 'Pipe and drain openings sealed with collars' },
      { text: 'Ponding test for at least 24 hours with no dampness below', critical: true, hint: 'Mark the water level at start and end' },
      { text: 'Protection screed laid over the membrane' },
    ],
  },
  {
    code: 'FLOOR',
    trade: 'flooring_tiling',
    name: 'Flooring and tiling',
    stage: 'flooring',
    description: 'Floor and wall tiles, stone flooring.',
    items: [
      { text: 'Base level; wet areas slope towards the drains', critical: true },
      { text: 'Tiles of the approved make, size and shade from one batch; none chipped' },
      { text: 'Joints even and in line, spacers used, grouted' },
      { text: 'No hollow sound when tiles are tapped', critical: true },
      { text: 'Level within 3 mm under a straight edge' },
      { text: 'Skirting at a uniform height and line' },
    ],
  },
  {
    code: 'FINISH',
    trade: null,
    name: 'Finishing before handover',
    stage: 'finishing',
    description: 'Walk-through of a finished unit before the snag list is closed.',
    items: [
      { text: 'Walls and ceilings free of cracks, dampness and patches' },
      { text: 'Paint: putty, primer and finish coats; even shade' },
      { text: 'Doors and windows open and close freely; locks, handles and stoppers fitted' },
      { text: 'All taps and fittings work with no leak', critical: true },
      { text: 'All switches, sockets and lights work; distribution board labelled', critical: true },
      { text: 'Glass, fittings and floors cleaned; debris removed' },
    ],
  },
  // Pass 12, 3.10: checklists for the trades a works job is quoted in. A first draft for the firm's engineer to edit.
  {
    code: 'PAINT',
    trade: 'painting',
    name: 'Painting',
    stage: 'finishing',
    description: 'Before and after each coat of interior or exterior paint.',
    items: [
      { text: 'Surface dry and sound: no dampness, loose plaster or efflorescence', critical: true, hint: 'Check damp patches with the back of the hand; new plaster cured at least 28 days' },
      { text: 'Cracks and holes filled; putty applied and sanded smooth' },
      { text: 'Primer coat applied evenly on the whole surface', critical: true },
      { text: 'Two finish coats, with an even shade and no brush or roller marks', critical: true },
      { text: 'Edges cut clean at ceilings, skirting, switches and frames' },
      { text: 'No runs, drips or patches seen in daylight' },
      { text: 'Floor, fittings, glass and frames protected before painting and cleaned after' },
    ],
  },
  {
    code: 'FCEIL',
    trade: 'false_ceiling',
    name: 'False ceiling',
    stage: 'finishing',
    description: 'Gypsum or POP false ceiling, before boards are closed and after finishing.',
    items: [
      { text: 'Ceiling level marked on all walls and checked with a water level or laser', critical: true },
      { text: 'Hangers and channels at the spacing in the maker\u2019s guide, fixed to the slab with anchors', critical: true, hint: 'Usually not more than 1.2 m apart' },
      { text: 'Electrical conduits, light cut-outs and AC openings in place before the boards are fixed' },
      { text: 'Boards screwed at the given spacing; joints taped and filled' },
      { text: 'Surface level with no sag or waves along a straight edge' },
      { text: 'Access panels where valves or junction boxes sit above the ceiling' },
    ],
  },
  {
    code: 'DOORWIN',
    trade: 'doors_windows',
    name: 'Doors and windows',
    stage: 'finishing',
    description: 'Frames, shutters and fittings of doors and windows.',
    items: [
      { text: 'Frames plumb, square and at the right level, fixed with holdfasts or anchors', critical: true },
      { text: 'Gap between frame and wall filled and sealed' },
      { text: 'Shutters open and close freely with an even gap all round' },
      { text: 'Hinges, locks, handles, tower bolts and stoppers fitted and working', critical: true },
      { text: 'Window tracks clean; sliding shutters run smoothly and lock' },
      { text: 'Glass fixed without cracks; beading and sealant complete' },
      { text: 'Rain test on outside windows: no water comes in' },
    ],
  },
  {
    code: 'DEMO',
    trade: 'demolition',
    name: 'Demolition',
    stage: 'other',
    description: 'Before and during breaking work in an occupied or neighbouring building.',
    items: [
      { text: 'Water, power and gas lines in the area cut off or rerouted', critical: true },
      { text: 'Support checked: no beam, column or load-bearing wall removed without the engineer\u2019s say', critical: true },
      { text: 'Area barricaded; neighbours and the occupants told of the dates and hours' },
      { text: 'Floors, fittings and neighbours\u2019 walls protected from falling debris and water' },
      { text: 'Workers wear helmets, gloves, goggles and shoes' },
      { text: 'Debris removed from site daily to the agreed dump, not left on the road' },
    ],
  },
];

/** Adds each starter checklist whose code is not there yet (an edited or retired one is left alone). Returns how many were added. */
export async function seedQaTemplates(tx: Tx): Promise<number> {
  let added = 0;
  for (const t of STARTER_TEMPLATES) {
    const [row] = await tx
      .insert(qaTemplates)
      .values({ code: t.code, name: t.name, stage: t.stage, description: t.description, trade: t.trade })
      .onConflictDoNothing({ target: qaTemplates.code })
      .returning({ id: qaTemplates.id });
    if (!row) continue;
    const existing = await tx.select({ id: qaTemplateItems.id }).from(qaTemplateItems).where(eq(qaTemplateItems.templateId, row.id)).limit(1);
    if (existing.length === 0) {
      await tx.insert(qaTemplateItems).values(t.items.map((c, i) => ({ templateId: row.id, lineNo: i + 1, text: c.text, critical: c.critical ?? false, hint: c.hint ?? null })));
    }
    added += 1;
  }
  return added;
}
