# Nodal Pro · Pin schedule

Turn a saved Nodal drawing into a pin-by-pin wiring report and compare it with an earlier revision. Filter by net, page or part, then print the rows you need or export them as CSV. The portable download includes the readable HTML application and its MIT-licensed source. The existing Nodal editor remains free and works independently.

**Free download.** If the tool saves you time, an optional €5 contribution supports development. All features and source are included for everyone, with no subscription.

## Start here

1. Extract the archive and open `Nodal-Pro.html` in a recent desktop browser. The example uses Nodal’s 555 LED flasher. Search for `470` to see both pins of its output resistor.
2. Select a saved `.nodal` circuit under **Open a circuit**. To compare versions, select the previous save of the same drawing under **Compare with an earlier revision**.
3. Choose **Changes only** to show additions, removals and changed pin records. A removed row shows its old values. **Previous** identifies the fields that changed on surviving pins.
4. Use **Export CSV** for a spreadsheet or **Print / PDF** for a paper copy or your browser’s Save as PDF option. Both include only the filtered rows. Clear filters for the full report.

## Reading the report

- Equal labels join nets across pages just as in Nodal. A row represents a component pin. Label symbols and wires without physical pins have no separate rows. A single pin on a net can be intentional. DNP means do not populate.
- References use Nodal’s export suffixes for duplicates. Revisions match by saved component ID and port ID. Deleting and redrawing a part creates new IDs. Automatic net renumbering can appear as a change. The comparison covers the displayed pin fields and which pins share each net.
- Formula-like CSV fields receive a leading apostrophe for spreadsheet safety. Import columns as text to preserve identifiers and leading zeroes.
- This is a schematic review aid. It does not infer actual cable lengths, routes or harness assembly instructions. Verify the report against the original drawing.
- The standalone file works offline. There is no activation, account, analytics or file upload. Browser and employer policies still apply. The circuit stays in memory until you reset, load another circuit or close the tab. Protect exported files as you would the original.

## Inspect or rebuild

The portable file contains readable JavaScript and license notices. To rebuild with Node 22 from the supplied source, run `npm ci` and `npm run build:pro`. Installing dependencies requires registry access or a populated cache. The build writes `dist-pro/Nodal-Pro.html`. Run `npm test -- src/__tests__/pro.test.ts` for the report tests. The MIT license permits inspection, modification and commercial use. Retain the license notices when redistributing.
