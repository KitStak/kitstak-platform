import { LABEL_COLORS as STORED_COLORS } from '@/server/db/schema/column-types';
import { LABEL_COLORS } from '@kitstak/ui/primitives/label-color';

export {
  LABEL_COLORS,
  type LabelColor,
  LABEL_COLOR_NAMES,
  isLabelColor,
  toLabelColor,
  type LabelColorVars,
  labelColorVars,
  PILL_TEXT_CLASS,
  pillTextColor,
  labelColorStyle,
  colorForString,
} from '@kitstak/ui/primitives/label-color';

/** Stops compiling when the palette this app stores and the shared palette are not the same list. */
export const STORED_LABEL_COLORS: typeof LABEL_COLORS = STORED_COLORS;
