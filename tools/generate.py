import argparse
import logging
import os
import subprocess
from pathlib import Path
from shutil import rmtree, copyfile
from typing import Literal

from process_utils import execute_command


SOURCE_FILES = [
  'hyperedgeimprover',
  'geomtypes',
  'hyperedgetree',
  'makepath',
  'connend',
  'actioninfo',
  'connectionpin',
  'obstacle',
  'junction',
  'shape',
  'hyperedge',
  'vertices',
  'mtst',
  'connector',
  'graph',
  'router'
]
ADAPTAGRAMS_VERSION = "2.0.0"


def check_adaptagrams_version(sources_path: Path, allow_untagged: bool = False) -> None:
  # An existing checkout is reused, so after a bump of ADAPTAGRAMS_VERSION the
  # old sources would be built without a word. Not switched automatically: the
  # checkout may hold local changes.
  expected = f'v{ADAPTAGRAMS_VERSION}'
  result = subprocess.run(['git', '-C', str(sources_path), 'describe', '--tags', '--exact-match'],
                          capture_output=True, text=True)
  found = result.stdout.strip()
  if found == expected:
    return
  if allow_untagged:
    # Log what is built, since the tag no longer tells.
    described = subprocess.run(['git', '-C', str(sources_path), 'describe', '--tags', '--always', '--dirty'],
                               capture_output=True, text=True)
    if described.returncode != 0:
      raise SystemExit(f'{sources_path.resolve()} is not a git checkout: {described.stderr.strip()}')
    logging.getLogger().warning(
      f'Building adaptagrams at {described.stdout.strip()}, not the release {expected}. '
      f'Do not commit the resulting dist/.')
    return
  raise SystemExit(
    f'{sources_path.resolve()} is at {found or "not a tagged commit"}, expected {expected}. Check out the tag there '
    f'(git -C {sources_path.resolve()} fetch origin tag {expected} && '
    f'git -C {sources_path.resolve()} checkout {expected}) or delete the directory. '
    f'To build another commit on purpose (CI, testing a libavoid fix) pass '
    f'--allow-untagged-adaptagrams or set LIBAVOID_ALLOW_UNTAGGED=1.')

logging.basicConfig()
logger = logging.getLogger()
logger.setLevel(logging.DEBUG)


def compiler_sources():
  """
  Space-separated libavoid sources to compile, relative to the repository root.
  """
  compiler_sources = ''
  for source_file in SOURCE_FILES:
    compiler_sources += f' ./build/adaptagrams/cola/libavoid/{source_file}.cpp'
  
  # add dependencies that has no public class interfaces
  compiler_sources += ' ' + ' '.join([
    './build/adaptagrams/cola/libavoid/geometry.cpp',
    './build/adaptagrams/cola/libavoid/visibility.cpp',
    './build/adaptagrams/cola/libavoid/uniqueid.cpp'
  ])
  # sources for that bindings are not implemented yet
  compiler_sources += ' ' + ' '.join([
    './build/adaptagrams/cola/libavoid/viscluster.cpp',
    './build/adaptagrams/cola/libavoid/orthogonal.cpp',
    './build/adaptagrams/cola/libavoid/scanline.cpp',
    './build/adaptagrams/cola/libavoid/vpsc.cpp',
  ])
  return compiler_sources


def compile(generated_sources_dir, dist_dir_name, debug=False, environment: Literal["web,worker"] | Literal["node"] = "web,worker"):
  try:
    os.mkdir(dist_dir_name)
  except FileExistsError:
    ...

  args = ''
  if debug:
    #  -s DISABLE_EXCEPTION_CATCHING=0
    args += ' -gsource-map --source-map-base http://localhost:8080/ -s RUNTIME_LOGGING=1 -s ASSERTIONS=1'
  else:
    # closure minifies the glue; keep it release-only so debug glue stays readable.
    # No ASSERTIONS in release: they imply EXCEPTION_STACK_TRACES (which can't be
    # turned off while ASSERTIONS are on), and then every C++ throw goes through JS
    # and captures a JS stack trace, which affects performance and build size.
    args += '-O3 -flto --closure 1'

  libavoid_js_dir_path = Path(__file__).parent.parent.resolve()
  # list of parameters: https://emsettings.surma.technology/
  # ALLOW_TABLE_GROWTH and ALLOW_TABLE_GROWTH are needed for support of larger diagrams. Without them runtime is out of memory with ~10 shapes and 2 connections between all of them
  # DYNAMIC_EXECUTION=0 keeps embind from generating its invokers with `new Function`, so the module runs where eval is
  # forbidden (e.g. a Content-Security-Policy without 'unsafe-eval'). EMBIND_AOT generates them at build time instead,
  # so calls stay as fast as with the generated ones.
  execute_command(f"""
  docker run \
  --rm \
  -v {str(libavoid_js_dir_path)}:/src -w /src/ \
  -u {os.getuid()}:{os.getgid()} \
  emscripten/emsdk:7.0.0 \
  em++ {args} \
    -lembind \
    -fwasm-exceptions \
    -s LLD_REPORT_UNDEFINED \
    -s FILESYSTEM=0 \
    -s MODULARIZE=1 \
    -s EXPORT_ES6=1 \
    -s EXPORT_NAME="'initAvoidModule'" \
    -s ENVIRONMENT="{environment}" \
    -s ABORT_ON_WASM_EXCEPTIONS=1 \
    -s EXIT_RUNTIME=1 \
    -s ALLOW_MEMORY_GROWTH=1 \
    -s ALLOW_TABLE_GROWTH=1 \
    -s DYNAMIC_EXECUTION=0 \
    -s EMBIND_AOT \
    -Ibuild/adaptagrams/cola/ \
    /src/embind/bindings.cpp \
    {compiler_sources()} \
    -o /src/build/{dist_dir_name}/libavoid.js
  """, logger)
  # -s CLOSURE_WARNINGS=error .. will show all warnings and errors, but also of emcc
  # -g .. for debug, -g4 is max level with source maps for browser
  # EXPORT_NAME ...  explanation: https://stackoverflow.com/a/30153119
  # source-map-base is required for browser recognition of source maps
  # -s STRICT=1 \
  # -s SAFE_HEAP=1 \
  # -fsanitize=address \
  # -e EMCC_AUTODEBUG=1 \

  # old params:
  # --no-entry \
  # -sDEFAULT_LIBRARY_FUNCS_TO_INCLUDE=$addFunction \
  # -s EXPORTED_FUNCTIONS=['_malloc'] \


def compile_sanitizer(dist_dir_name='dist_sanitizer'):
  """
  Maintainer-only build with AddressSanitizer + LeakSanitizer for
  `npm run leakcheck` (tools/leakcheck/). Node only, unoptimised enough for
  readable reports; exports __lsan_do_recoverable_leak_check so JS can run a
  leak check after a scenario. Not shipped.
  """
  try:
    os.mkdir(dist_dir_name)
  except FileExistsError:
    ...
  libavoid_js_dir_path = Path(__file__).parent.parent.resolve()
  execute_command(f"""
  docker run \
  --rm \
  -v {str(libavoid_js_dir_path)}:/src -w /src/ \
  -u {os.getuid()}:{os.getgid()} \
  emscripten/emsdk:7.0.0 \
  em++ -O1 -g -fsanitize=address \
    -lembind \
    -fwasm-exceptions \
    -s FILESYSTEM=0 \
    -s MODULARIZE=1 \
    -s EXPORT_ES6=1 \
    -s EXPORT_NAME="'initAvoidModule'" \
    -s ENVIRONMENT=node \
    -s ALLOW_MEMORY_GROWTH=1 \
    -s ALLOW_TABLE_GROWTH=1 \
    -s EXPORTED_FUNCTIONS=___lsan_do_recoverable_leak_check,_malloc,_free \
    -Ibuild/adaptagrams/cola/ \
    /src/embind/bindings.cpp \
    {compiler_sources()} \
    -o /src/build/{dist_dir_name}/libavoid.mjs
  """, logger)


def main():
  """
  Run emcc compiler
  """
  parser = argparse.ArgumentParser(description='Build the libavoid-js wasm modules.')
  parser.add_argument('--sanitizer', action='store_true',
                      help='only build the AddressSanitizer variant into build/dist_sanitizer (for npm run leakcheck)')
  parser.add_argument('--allow-untagged-adaptagrams', action='store_true',
                      default=os.environ.get('LIBAVOID_ALLOW_UNTAGGED') == '1',
                      help='build the adaptagrams checkout at any commit, not only the release tag '
                           '(also LIBAVOID_ALLOW_UNTAGGED=1). For CI and testing; do not commit the resulting dist/')
  options = parser.parse_args()

  # build directory
  try:
    os.mkdir('build')
  except FileExistsError:
    ...
  os.chdir('build')

  # build sources
  adaptagrams_sources_path = Path('./adaptagrams')
  if adaptagrams_sources_path.exists() != True or adaptagrams_sources_path.is_dir() != True:
    execute_command(f'git clone https://github.com/Aksem/adaptagrams.git -b v{ADAPTAGRAMS_VERSION}', logger)
  check_adaptagrams_version(adaptagrams_sources_path, options.allow_untagged_adaptagrams)

  if options.sanitizer:
    logger.info('Build sanitizer version')
    compile_sanitizer()
    return

  # remove old build data if exists
  logger.info('Remove old builds if they exist')
  dirs_to_recreate = [
    'generated_web',
    'generated_debug',
    'generated_node',
    'dist_debug',
    'dist_web',
    'dist_node',
    '../dist',
    '../examples/dist',
    '../examples/debug-src/generated',
    '../examples/debug-dist',
    '../src/generated'
  ]
  for dir_to_delete in dirs_to_recreate:
    try:
      rmtree(dir_to_delete)
    except FileNotFoundError:
      ...

  for dir_to_create in dirs_to_recreate:
    try:
      os.mkdir(dir_to_create)
    except FileExistsError:
      ...

  logger.info('Build debug version')
  output_dir = 'generated_debug'
  compile(output_dir, 'dist_debug', debug=True)
  copyfile('dist_debug/libavoid.js', '../examples/debug-src/generated/libavoid.js')
  copyfile('dist_debug/libavoid.wasm', '../examples/debug-src/generated/libavoid.wasm')
  copyfile('dist_debug/libavoid.wasm.map', '../examples/debug-src/generated/libavoid.wasm.map')
  
  # logger.info('Build API documentation')
  # execute_command('npm run api-docs', logger, '../')

  logger.info('Build production version for web')
  output_dir = 'generated_web'
  compile(output_dir, 'dist_web', debug=False)
  copyfile('dist_web/libavoid.js', '../src/generated/libavoid.js')
  copyfile('dist_web/libavoid.wasm', '../src/generated/libavoid.wasm')

  logger.info('Build production version for node')
  output_dir = 'generated_node'
  compile(output_dir, 'dist_node', debug=False, environment='node')
  # wasm is the same for all envs, copy only js
  copyfile('dist_node/libavoid.js', '../src/generated/libavoid.mjs')


if __name__ == '__main__':
  main()
