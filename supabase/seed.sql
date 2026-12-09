-- ============================================================================
-- Pykachu Go — Supabase Seed Data (6 Team Login IDs + Config/Puzzles)
-- Run this AFTER supabase/schema.sql in Supabase Dashboard -> SQL Editor
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;
SET search_path TO public, extensions;

-- 1. Seed Game Metadata
INSERT INTO public.game_meta (id, epoch, catalog_version)
VALUES (1, 1, 1)
ON CONFLICT (id) DO NOTHING;

-- 2. Seed Default Admin Account only if missing (re-running seed preserves customized admin passwords)
INSERT INTO public.admins (email, password, password_hash, updated_at)
VALUES (
  'admin@pykachu.go',
  '[HASHED]',
  crypt('1234', gen_salt('bf', 10)),
  NOW()
)
ON CONFLICT (email) DO NOTHING;

-- 3. Seed Game Config (from config.json)
INSERT INTO public.game_config (id, config)
VALUES (
  1,
  $cfg${
    "languages": [
      { "value": "PYTHON", "label": "PYTHON", "icon": "assets/img/python.png" },
      { "value": "CPP", "label": "C++", "icon": "assets/img/cpp.svg" }
    ],
    "missionTypes": [
      { "value": "GRASS", "label": "GRASS", "icon": "assets/img/grass.png" },
      { "value": "FIRE", "label": "FIRE", "icon": "assets/img/fire.png" },
      { "value": "WATER", "label": "WATER", "icon": "assets/img/water.png" },
      { "value": "GROUND", "label": "GROUND", "icon": "assets/img/ground.png" },
      { "value": "ROCK", "label": "ROCK", "icon": "assets/img/rock.png" },
      { "value": "GHOST", "label": "GHOST", "icon": "assets/img/ghost.png" },
      { "value": "FAIRY", "label": "FAIRY", "icon": "assets/img/fairy.png" },
      { "value": "PIKACHU", "label": "PIKACHU", "icon": "assets/img/pikachu.png" }
    ],
    "missionGroups": [
      {
        "label": "LEVEL 1: ELEMENTAL",
        "level": "L1",
        "labelClass": "text-blue-400",
        "missions": [
          { "value": "L1_GRASS", "label": "GRASS SECTOR", "icon": "assets/img/grass.png" },
          { "value": "L1_FIRE", "label": "FIRE SECTOR", "icon": "assets/img/fire.png" },
          { "value": "L1_WATER", "label": "WATER SECTOR", "icon": "assets/img/water.png" },
          { "value": "L1_GROUND", "label": "GROUND SECTOR", "icon": "assets/img/ground.png" },
          { "value": "L1_ROCK", "label": "ROCK SECTOR", "icon": "assets/img/rock.png" }
        ]
      },
      {
        "label": "LEVEL 2: ELITE",
        "level": "L2",
        "labelClass": "text-yellow-500",
        "missions": [
          { "value": "L2_GHOST", "label": "GHOST ASCENT", "icon": "assets/img/ghost.png" },
          { "value": "L2_FAIRY", "label": "FAIRY STRIKE", "icon": "assets/img/fairy.png" }
        ]
      },
      {
        "label": "LEVEL 3: ULTIMATE",
        "level": "L3",
        "labelClass": "text-red-500",
        "missions": [
          { "value": "L3_PIKACHU", "label": "PIKACHU GO", "icon": "assets/img/pikachu.png" }
        ]
      }
    ]
  }$cfg$::JSONB
)
ON CONFLICT (id) DO UPDATE SET
  config = EXCLUDED.config,
  updated_at = NOW();

-- 4. Seed Memes (from meme.json)
INSERT INTO public.memes (memeid, ytlink, starttime, endtime)
VALUES
  ('M01', 'https://youtube.com/shorts/imZI0iVzSsg?si=jUofRCxm5j8b1Spq', 0, 0),
  ('M02', 'https://youtube.com/shorts/EOldTdkTgL0?si=iPXQE-aWWuskql2P', 0, 0)
ON CONFLICT (memeid) DO UPDATE SET
  ytlink = EXCLUDED.ytlink,
  starttime = EXCLUDED.starttime,
  endtime = EXCLUDED.endtime,
  updated_at = NOW();

-- 5. Seed starter teams non-destructively (safe to re-run with 300+ imported teams).
-- Existing teams (T007+), sessions, logs, progress, and bcrypt password hashes are preserved.
-- Import additional teams (e.g. T007–T300) via Admin Console -> Teams -> Import CSV (chunked 25/batch).
INSERT INTO public.teams (tid, team, email, emails, security_key, team_members)
VALUES
  ('T001', 'PRANAV', 'pranavpaunikar16@gmail.com', ARRAY['pranavpaunikar16@gmail.com'], '[HASHED]', ARRAY['A', 'B', 'C', 'D']),
  ('T002', 'TEAM1', 'pranavpaunikar58@gmail.com', ARRAY['pranavpaunikar58@gmail.com'], '[HASHED]', ARRAY['A', 'B', 'C', 'D']),
  ('T003', 'TEAM2', 'paunikarpranav58@gmail.com', ARRAY['paunikarpranav58@gmail.com'], '[HASHED]', ARRAY['A', 'B', 'C', 'D']),
  ('T004', 'TEAM3', 'paunikarmohan68@gmail.com', ARRAY['paunikarmohan68@gmail.com'], '[HASHED]', ARRAY['A', 'B', 'C', 'D']),
  ('T005', 'TEAM4', 'auron.sbjitmr@gmail.com', ARRAY['auron.sbjitmr@gmail.com'], '[HASHED]', ARRAY['A', 'B', 'C', 'D']),
  ('T006', 'TEAM5', 'pranavpaunikar.ml24@sbjit.edu.in', ARRAY['pranavpaunikar.ml24@sbjit.edu.in'], '[HASHED]', ARRAY['A', 'B', 'C', 'D'])
ON CONFLICT (tid) DO UPDATE SET
  team = EXCLUDED.team,
  email = EXCLUDED.email,
  emails = EXCLUDED.emails,
  team_members = EXCLUDED.team_members,
  updated_at = NOW();

-- 6. Seed Puzzles (from puzzle.json: IDs 1 - 7)
INSERT INTO public.puzzles (
  id, linkid, badge_id, question_python, question_cpp, answer,
  next_puzzle_id, start_code, requires_start_code, location_clue,
  level, points, hint, has_hint, hint_penalty, pokemon_id, pokemon_name
)
VALUES
  (
    1, 'XG01', 1,
    $py1$def func(n):
    return n * 3 + 5

x = func(4)
y = func(2)
z = x - y * 2
print(z)$py1$,
    $cpp1$#include <iostream>
using namespace std;

int func(int n) {
    return n * 3 + 5;
}

int main() {
    int x = func(4);
    int y = func(2);
    int z = x - y * 2;
    cout << z << endl;
    return 0;
}$cpp1$,
    '-5', ARRAY[2, 6]::BIGINT[], 'START', TRUE, 'CSE entrance - openspace',
    1, 10, 'BODMAS', TRUE, 60, 39, 'Jigglypuff'
  ),
  (
    2, 'XG02', NULL,
    $py2$def func(n):
    return n * 2 + 3

x = func(5)
y = func(3)
z = x - y
print(z)$py2$,
    $cpp2$#include <iostream>
using namespace std;

int func(int n) {
    return n * 2 + 3;
}

int main() {
    int x = func(5);
    int y = func(3);
    int z = x - y;
    cout << z << endl;
    return 0;
}$cpp2$,
    '4', ARRAY[3]::BIGINT[], NULL, FALSE, 'Mechanical Workshop',
    1, 10, 'Simple arithmetic', TRUE, 60, 7, 'Squirtle'
  ),
  (
    3, 'XG03', NULL,
    $py3$def func(n):
    return n ** 2

x = func(3)
y = func(2)
z = x + y
print(z)$py3$,
    $cpp3$#include <iostream>
using namespace std;

int func(int n) {
    return n * n;
}

int main() {
    int x = func(3);
    int y = func(2);
    int z = x + y;
    cout << z << endl;
    return 0;
}$cpp3$,
    '13', ARRAY[4]::BIGINT[], NULL, FALSE, 'Back Stage',
    1, 10, 'Power of 2', TRUE, 60, 4, 'Charmander'
  ),
  (
    4, 'XG04', 3,
    $py4$def func(n):
    return n * 4 - 1

x = func(2)
y = func(3)
z = y - x
print(z)$py4$,
    $cpp4$#include <iostream>
using namespace std;

int func(int n) {
    return n * 4 - 1;
}

int main() {
    int x = func(2);
    int y = func(3);
    int z = y - x;
    cout << z << endl;
    return 0;
}$cpp4$,
    '4', ARRAY[5]::BIGINT[], 'GRASS', TRUE, 'M215 back door',
    1, 10, 'Linear function: work out func(2) and func(3) first, then subtract.', TRUE, 60, 27, 'Sandshrew'
  ),
  (
    5, 'XG05', NULL,
    $py5$def mystery(a, b):
    if a > b:
        return a * 2 - b
    else:
        return b * 2 - a

x = mystery(5, 3)
y = mystery(4, 7)
z = x + y
print(z)$py5$,
    $cpp5$#include <iostream>
using namespace std;

int mystery(int a, int b) {
    if (a > b)
        return a * 2 - b;
    else
        return b * 2 - a;
}

int main() {
    int x = mystery(5, 3);
    int y = mystery(4, 7);
    int z = x + y;
    cout << z << endl;
    return 0;
}$cpp5$,
    '17', ARRAY[6]::BIGINT[], NULL, FALSE, 'AIML Entrance',
    2, 20, 'Conditional logic', TRUE, 60, 6, 'Charizard'
  ),
  (
    6, 'XG06', NULL,
    $py6$def transform(n):
    total = 0
    for i in range(1, n+1):
        total += i * 2
    return total

result = transform(4) + transform(3)
print(result)$py6$,
    $cpp6$#include <iostream>
using namespace std;

int transform(int n) {
    int total = 0;
    for (int i = 1; i <= n; i++)
        total += i * 2;
    return total;
}

int main() {
    int result = transform(4) + transform(3);
    cout << result << endl;
    return 0;
}$cpp6$,
    '32', ARRAY[7, 3]::BIGINT[], NULL, FALSE, 'M308',
    2, 20, 'Sum of series', TRUE, 60, 658, 'Greninja'
  ),
  (
    7, 'XG07', NULL,
    $py7$def ultimate(x, y, z):
    return (x + y) * z - (x * y)

result = ultimate(3, 4, 5)
print(result)$py7$,
    $cpp7$#include <iostream>
using namespace std;

int ultimate(int x, int y, int z) {
    return (x + y) * z - (x * y);
}

int main() {
    int result = ultimate(3, 4, 5);
    cout << result << endl;
    return 0;
}$cpp7$,
    '23', '{}'::BIGINT[], NULL, FALSE, 'G007',
    3, 30, NULL, FALSE, 60, 25, 'Pikachu'
  )
ON CONFLICT (id) DO UPDATE SET
  linkid = EXCLUDED.linkid,
  badge_id = EXCLUDED.badge_id,
  question_python = EXCLUDED.question_python,
  question_cpp = EXCLUDED.question_cpp,
  answer = EXCLUDED.answer,
  next_puzzle_id = EXCLUDED.next_puzzle_id,
  start_code = EXCLUDED.start_code,
  requires_start_code = EXCLUDED.requires_start_code,
  location_clue = EXCLUDED.location_clue,
  level = EXCLUDED.level,
  points = EXCLUDED.points,
  hint = EXCLUDED.hint,
  has_hint = EXCLUDED.has_hint,
  hint_penalty = EXCLUDED.hint_penalty,
  pokemon_id = EXCLUDED.pokemon_id,
  pokemon_name = EXCLUDED.pokemon_name,
  updated_at = NOW();

-- 7. ONE-TIME TEAM PASSWORD SETUP (Uncomment, replace <YOUR_TEAM_PASSWORD>, and run once if not importing CSV)
-- Manage admins and team security keys directly in Admin Console -> Admin Accounts / Teams.
/*
UPDATE public.teams
SET
  security_key = '[HASHED]',
  security_key_hash = crypt(UPPER('<YOUR_TEAM_PASSWORD>'), gen_salt('bf', 10)),
  updated_at = NOW()
WHERE tid IN ('T001','T002','T003','T004','T005','T006');
*/

-- Verify seeded teams & hash status (does not print any secrets)
SELECT
  tid,
  team,
  email,
  CASE
    WHEN COALESCE(NULLIF(TRIM(security_key_hash), ''), '') <> '' THEN 'HASHED_OK'
    ELSE 'RUN_STEP_7_PASSWORD_BLOCK'
  END AS key_status
FROM public.teams
ORDER BY tid;

