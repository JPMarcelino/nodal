# Pin schedule

In Nodal, choose **File → Export → Pin schedule** to review the whole drawing. The report uses the open circuit, including unsaved edits. You can compare it with another save without changing your drawing. Files stay on your device.

1. Choose **Compare with a file** and pick an earlier save of the same drawing.
2. Select **Changes only** to show additions, removals and changed pin records. A removed row shows its old values. **Previous** identifies the fields that changed on surviving pins.
3. Filter by part or net and export the matching rows to CSV or print them. The filter applies across all pages.

## Reading the report

- Equal labels join nets across pages just as in Nodal. A row represents a component pin. Label symbols and wires without physical pins have no separate rows. A single pin on a net can be intentional. DNP means do not populate.
- References use Nodal’s export suffixes for duplicates. Revisions match by saved component ID and port ID. Deleting and redrawing a part creates new IDs. Automatic net renumbering can appear as a change. The comparison covers the displayed pin fields and which pins share each net.
- Formula-like CSV fields receive a leading apostrophe for spreadsheet safety. Import columns as text to preserve identifiers and leading zeroes.
- This is a schematic review aid. It does not infer actual cable lengths, routes or harness assembly instructions. Verify the report against the original drawing.
