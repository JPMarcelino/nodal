# Nodal

Draw a circuit, show how it works and export a diagram for a report or a build log. Nodal is a free, [open-source](LICENSE) schematic editor for the web, Windows and Linux. No account needed.

**[Open Nodal in your browser](https://jpmarcelino.github.io/nodal/)** · [Download for Windows or Linux](https://github.com/JPMarcelino/nodal/releases/latest) · [User guide](docs/Guide.md)

![Nodal showing an LM358 amplifier with the feedback path highlighted in teal and the gain calculation below the circuit](docs/screenshot.png)

## Try a circuit

On your first visit, choose **Explore it** to open a 555 LED flasher. Move a part and watch the wires follow. Choose **Export** to save a PNG or SVG. Leave **Include circuit** on and you can open the picture in Nodal again to keep editing.

Prefer the desktop app? Choose the Windows installer ending in `-setup.exe`, or the Linux `.deb` or `.rpm` for your distribution. The screenshots here show the current source build. Desktop releases may have fewer features.

## See what changed between two saves

Both versions of the amplifier above have a gain of 11. Can you spot what changed?

1. Download [op-amp.nodal](examples/op-amp.nodal) and [op-amp-before.nodal](examples/op-amp-before.nodal) using **Download raw file** on GitHub.
2. Open `op-amp.nodal` with **File → Open**. Choose **Export → Pin schedule**.
3. Choose **Compare with a file**, select `op-amp-before.nodal` and tick **Changes only**.

![The pin schedule shows five changed pins out of nine, with the old values and net name in the Previous column](docs/pin-schedule.png)

Both resistors halved in value and the output changed from `Out` to `Vout`. The [pin schedule](docs/Pin-schedule.md) shows the five affected pins. You can save the filtered rows as CSV or print them to PDF.

## Make a symbol from a pin list

Choose **+ New** beside **My symbols**, then **Generate from pins**. Try the **8-Pin IC** template, or paste a pin table from a datasheet. Check the preview and choose **Generate symbol**.

![Nodal's symbol generator with pin names on the left and a numbered eight-pin IC preview on the right](docs/symbols.png)

## Go further

- [Draw wires and label nets](docs/Guide.md#wiring), [add equations](docs/Guide.md#maths-latex) or [walk someone through a circuit](docs/Guide.md#explaining-a-circuit).
- [Save and export](docs/Guide.md#files-and-export) a bill of materials, a SPICE or KiCad netlist, or a drawing for print.
- [Check what stays on your device](docs/Guide.md#security-and-privacy) before sharing a drawing.
- [Find a keyboard shortcut](docs/Guide.md#keyboard-shortcuts), [run Nodal locally](docs/Guide.md#development) or [connect an AI agent](src/mcp/README.md).

## Feedback

If something gets in the way, [open an issue](https://github.com/JPMarcelino/nodal/issues) and tell me what you were trying to draw. A small example helps. Please leave out private schematics and share links.

<!-- optional-coffee -->
If Nodal helps you, thank you for using it. Sharing it with someone who could use it is always appreciated.
<!-- /optional-coffee -->
