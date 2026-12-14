// The Slurm job script (submit.sh) of one campaign. Pure text: every value that
// reaches it was checked (config.js, campaignBuilder.js) and is shell-quoted
// here again. What the job does:
//   - asks Slurm for one GPU on the GPU partition (on GPU6 Slurm hands out one
//     24 GB MIG slice and sets CUDA_VISIBLE_DEVICES itself),
//   - activates the site's BindCraft2 environment the way the site does it,
//   - refuses to run if Slurm gave it more than one GPU device (BindCraft2
//     otherwise takes every GPU it can see and runs out of memory),
//   - points JAX at the shared compile cache of the card it was given,
//   - runs `bindcraft design settings.json --metadata metadata.json`.
const { shellQuote } = require('./shell');

const SETTINGS_FILE = 'settings.json';
const METADATA_FILE = 'metadata.json';
const SUBMIT_FILE = 'submit.sh';

const GPU_GUARD = String.raw`devices=$(printf '%s' "\${CUDA_VISIBLE_DEVICES:-}" | tr ',' '\n' | grep -c .)
if [ "$devices" -ne 1 ]; then
  echo "bindcraft2: Slurm gave this job \${devices} GPU devices (CUDA_VISIBLE_DEVICES='\${CUDA_VISIBLE_DEVICES:-}'); exactly one is needed. BindCraft2 would use every GPU it can see and run out of memory, so nothing is started." >&2
  exit 3
fi`.replace(/\\\$/g, '$');

// The name of the card the job was given, as BindCraft2 itself writes it into a
// cache folder name (anything but letters and digits becomes _).
const CARD_NAME = String.raw`card=""
case "$CUDA_VISIBLE_DEVICES" in
  MIG-*|GPU-*) card=$(nvidia-smi -L 2>/dev/null | awk -v id="$CUDA_VISIBLE_DEVICES" '/^GPU [0-9]+:/ {name=$0; sub(/^GPU [0-9]+: /, "", name); sub(/ \(UUID:.*$/, "", name)} index($0, id) {print name; exit}') ;;
  *) card=$(nvidia-smi --query-gpu=name --format=csv,noheader -i "$CUDA_VISIBLE_DEVICES" 2>/dev/null | head -1) ;;
esac
card=$(printf '%s' "$card" | sed -E 's/[^A-Za-z0-9]+/_/g; s/^_+//; s/_+$//')`;

// jobName: "bc2-<name>". config: services/config.js. extraEnvironment: lines
// "NAME=value" a later addition needs exported. extraArguments: more words for
// the bindcraft command (campaignBuilder.js's extraArguments).
function buildSubmitScript({ jobName, config, extraEnvironment = [], extraArguments = [] }) {
  const lines = [
    '#!/bin/bash',
    `#SBATCH --job-name=${jobName}`,
    `#SBATCH --partition=${config.partition}`,
    '#SBATCH --gres=gpu:1',
    '#SBATCH --nodes=1',
    '#SBATCH --ntasks=1',
    `#SBATCH --cpus-per-task=${config.cpusPerTask}`,
    `#SBATCH --mem=${config.memory}`,
    `#SBATCH --time=${config.timeLimit}`,
    '',
    '# BindCraft2 campaign. Written by the BindCraft2 module; the settings are in',
    `# ${SETTINGS_FILE}, what is recorded with the campaign is in ${METADATA_FILE}.`,
    '',
    `export MAMBA_EXE=${shellQuote(config.mambaExe)}`,
    `export MAMBA_ROOT_PREFIX=${shellQuote(config.mambaRootPrefix)}`,
    'eval "$("$MAMBA_EXE" shell hook -s bash)"',
    `micromamba activate ${shellQuote(config.envName)}`,
    `export BINDCRAFT_WEIGHTS=${shellQuote(config.weightsDir)}`,
    `export BINDCRAFT_WORKERS_PER_GPU=${shellQuote(String(config.workersPerGpu))}`,
    '',
    // eslint-disable-next-line no-template-curly-in-string
    'echo "bindcraft2: $(hostname), job ${SLURM_JOB_ID:-?}, CUDA_VISIBLE_DEVICES=${CUDA_VISIBLE_DEVICES:-unset}"',
    'nvidia-smi -L || true',
    GPU_GUARD,
    '',
    '# Compiled code is run by whoever loads it, so the compile cache is per user (a folder only that',
    '# user can use) and, below it, per card type.',
    CARD_NAME,
    `cache_root=${shellQuote(config.compileCacheDir)}`,
    'user_cache="$cache_root/$(id -un)"',
    'if [ -n "$card" ] && mkdir -p "$user_cache" 2>/dev/null && [ ! -L "$user_cache" ] && [ -O "$user_cache" ] && chmod 700 "$user_cache" 2>/dev/null \\',
    '    && mkdir -p "$user_cache/$card" 2>/dev/null && [ -w "$user_cache/$card" ]; then',
    '  export JAX_COMPILATION_CACHE_DIR="$user_cache/$card"',
    'else',
    '  echo "bindcraft2: the compile cache $user_cache/$card cannot be used (not owned or not writable by you); this campaign compiles into its own folder." >&2',
    'fi',
    ''
  ];
  for (const line of extraEnvironment) {
    if (!/^[A-Z_][A-Z0-9_]*=/.test(line)) throw new Error(`Not an environment line: ${line}`);
    const at = line.indexOf('=');
    lines.push(`export ${line.slice(0, at)}=${shellQuote(line.slice(at + 1))}`);
  }
  const command = ['bindcraft', 'design', SETTINGS_FILE, '--metadata', METADATA_FILE, ...extraArguments.map(shellQuote)].join(' ');
  lines.push(command, 'status=$?', 'echo "bindcraft2: bindcraft exited with status $status"', 'exit $status', '');
  return lines.join('\n');
}

// The command a person sees in the preview.
function commandLine(extraArguments = []) {
  return ['bindcraft', 'design', SETTINGS_FILE, '--metadata', METADATA_FILE, ...extraArguments.map(shellQuote)].join(' ');
}

module.exports = { buildSubmitScript, commandLine, SETTINGS_FILE, METADATA_FILE, SUBMIT_FILE };
