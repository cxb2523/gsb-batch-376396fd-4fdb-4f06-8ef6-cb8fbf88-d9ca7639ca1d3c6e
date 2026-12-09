// Reading project files (STUDIO_DATA/projects/<id>.json): check the format version and upgrade older files.
// The format is described in docs/project-format.md. When you change the shape of `Project` in a way an older
// file cannot be read as-is, raise PROJECT_FORMAT_VERSION in shared/timeline.ts, add a step to UPGRADES below,
// add a test in tests/project-format.test.ts and a line to the changelog in docs/project-format.md.
import type {Project} from './types';
import {DEFAULT_BRAND, DEFAULT_CAPTION_STYLE, NEUTRAL_GRADE, PROJECT_FORMAT_VERSION} from './timeline';

export {PROJECT_FORMAT_VERSION};

export class ProjectFormatError extends Error {}

type Raw = Record<string, unknown>;

/**
 * Upgrade steps: UPGRADES[n] turns a format-n file into a format-(n+1) file.
 * 0 → 1: files written before the format had a version. Fill in every field a format-1 file must have.
 */
const UPGRADES: ((p: Raw) => void)[] = [
  (p) => {
    for (const k of ['assets', 'segments', 'zooms', 'captions', 'overlays', 'audio', 'markers']) if (!Array.isArray(p[k])) p[k] = [];
    p.name ??= 'Untitled';
    p.width ??= 1920;
    p.height ??= 1080;
    p.fps ??= 25;
    p.captionStyle = {...DEFAULT_CAPTION_STYLE, ...(p.captionStyle as object | undefined)};
    p.color = {...structuredClone(NEUTRAL_GRADE), ...(p.color as object | undefined)};
    p.brand = {...DEFAULT_BRAND, ...(p.brand as object | undefined)};
    p.updatedAt ??= 0;
  },
];

/**
 * Turn parsed JSON into a Project of the current format. Throws ProjectFormatError (one readable line) when the
 * data is not a project or was written by a newer Studio. The input object is not modified.
 */
export function readProject(data: unknown, source = 'project file'): Project {
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new ProjectFormatError(`${source} is not a Studio project (expected a JSON object)`);
  const p = structuredClone(data) as Raw;
  if (typeof p.id !== 'string' || !p.id) throw new ProjectFormatError(`${source} is not a Studio project (no "id")`);
  const v = p.formatVersion === undefined ? 0 : p.formatVersion;
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 0) throw new ProjectFormatError(`${source} has an invalid formatVersion ${JSON.stringify(p.formatVersion)}`);
  if (v > PROJECT_FORMAT_VERSION) {
    throw new ProjectFormatError(`${source} uses project format ${v}, but this Studio reads up to format ${PROJECT_FORMAT_VERSION}. Update Studio (git pull) to open it.`);
  }
  for (let n = v; n < PROJECT_FORMAT_VERSION; n++) UPGRADES[n](p);
  p.formatVersion = PROJECT_FORMAT_VERSION;
  return p as unknown as Project;
}
