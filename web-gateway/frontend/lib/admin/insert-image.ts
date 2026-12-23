import { TextSelection } from "@tiptap/pm/state";
import type { Editor } from "@tiptap/core";

/**
 * Puts a block image at the selection and the cursor in the line after it, which
 * is made when there is none to write in. `setImage` alone leaves the new image
 * selected, and the next key typed replaces a selected image.
 */
export function insertImage(editor: Editor, attrs: { src: string; alt?: string; title?: string }): boolean {
  return editor
    .chain()
    .focus()
    .setImage(attrs)
    .command(({ tr, state, dispatch }) => {
      if (!dispatch) return true;
      const { $to } = tr.selection;
      // Already in a line of text: nothing is selected that a key could replace.
      if ($to.parent.isTextblock) return true;
      if (!$to.nodeAfter?.isTextblock) tr.insert($to.pos, state.schema.nodes.paragraph.create());
      tr.setSelection(TextSelection.create(tr.doc, $to.pos + 1)).scrollIntoView();
      return true;
    })
    .run();
}
