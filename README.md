# PC-ALE 2.0 Terminal Appliance

A dedicated ALE terminal. The build plan is in docs/plan.md. What it carries of the original
PC-ALE, and what it lacks, is in docs/pcale-feature-audit.md.

## Modem core: pinned through the mARScom index

greybeard-ale-public and phoenix_nest_mars are archived; their code moved to the mARScom
repositories. The maintained source of the station's revisions is the mARScom index,
[Alex-Pennington/mARScom](https://github.com/Alex-Pennington/mARScom), pinned at `marscom/mARScom`.

Every repository the index assembles from is a submodule under `marscom/`, pinned to the commit
the index names:

| Submodule | Pinned by |
|---|---|
| `marscom/mARScom-{station,link,modem,web,network,apps,contracts,audit}` | the index's `station-pins.txt` |
| `marscom/greybeard-ale-public`, `marscom/phoenix_nest_mars` (archived bases) | the index's `station-candidate.json` (`base`, `core_base`) |

`scripts/assemble-marscom.sh` checks those pins, runs the index's own `station-tree.py`, and
refuses the result unless its commits and trees equal the index's release candidate. It writes:

- `build/marscom/station`: the modem core and factory image, in the greybeard-ale layout;
- `build/marscom/station-core/P`: the appliance core, whose `pna_ale` the ALE host links.

`scripts/build-core.sh`, `scripts/build-host.sh`, `scripts/build-ale.sh` and `image/stage.sh` run it
first. To move the pin, move `marscom/mARScom` and then every child to the commits its new
`station-pins.txt` names; the script names any child left behind.

```sh
git submodule update --init
scripts/build-host.sh
```
