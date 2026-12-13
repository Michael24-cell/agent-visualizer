import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AppConfig } from '@harness/config';
import {
  BriefFileStatusSchema,
  CommandResponseSchema,
  ProjectResponseSchema,
} from '@harness/contracts';
import { createService } from './app.js';

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { force: true, recursive: true });
});

let counter = 0;
const commandId = () =>
  `00000000-0000-4000-a000-${String((counter += 1)).padStart(12, '0')}`;

function setup() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'harness-brief-')));
  directories.push(root);
  const folder = join(root, 'repo');
  mkdirSync(folder);
  const config: AppConfig = {
    host: '127.0.0.1',
    port: 4317,
    dataDirectory: root,
    databasePath: join(root, 'test.db'),
    sessionToken: 'c'.repeat(64),
    allowedOrigins: ['http://127.0.0.1:5173'],
    demoProject: false,
    runtime: { kind: 'simulated' },
    claudeKeyPresent: false,
    folderRoot: root,
    local: {
      baseUrl: 'http://127.0.0.1:11434/v1',
      model: 'qwen2.5-coder:7b',
      tools: 'basic',
    },
  };
  const service = createService(config);
  const headers = {
    origin: 'http://127.0.0.1:5173',
    'x-harness-session': config.sessionToken,
  };
  return {
    root,
    folder,
    service,
    get: (url: string) => service.inject({ method: 'GET', url, headers }),
    post: (url: string, payload: object) =>
      service.inject({ method: 'POST', url, headers, payload }),
  };
}

describe('saving the Overview into the folder', () => {
  it('shows what is there, writes exactly what was shown, and never replaces a file without agreement', async () => {
    const api = setup();
    const created = CommandResponseSchema.parse(
      (
        await api.post('/api/projects', {
          commandId: commandId(),
          name: 'Digest',
          repositoryPath: api.folder,
        })
      ).json(),
    );
    const projectId = created.project.projection.projectId;
    const read = async () =>
      ProjectResponseSchema.parse(
        (await api.get(`/api/projects/${projectId}`)).json(),
      );
    const status = async (path = 'OVERVIEW.md') =>
      BriefFileStatusSchema.parse(
        (
          await api.get(
            `/api/projects/${projectId}/brief/file?path=${encodeURIComponent(path)}`,
          )
        ).json(),
      );

    let project = await read();
    expect(await status()).toEqual({
      path: 'OVERVIEW.md',
      exists: false,
      same: false,
    });

    // A new file.
    const write = (body: object) =>
      api.post(`/api/projects/${projectId}/brief/file`, {
        commandId: commandId(),
        expectedSequence: project.projection.brief.lastSequence,
        path: 'OVERVIEW.md',
        digest: project.brief.digest,
        ...body,
      });
    const first = await write({});
    expect(first.statusCode).toBe(201);
    expect(readFileSync(join(api.folder, 'OVERVIEW.md'), 'utf8')).toBe(
      project.brief.markdown,
    );
    project = await read();
    expect(project.projection.brief.file).toMatchObject({
      path: 'OVERVIEW.md',
      digest: project.brief.digest,
    });
    expect((await status()).same).toBe(true);

    // Someone edits the file: saving again needs agreement to replace it.
    writeFileSync(join(api.folder, 'OVERVIEW.md'), '# My own notes\n');
    const refused = await write({});
    expect(refused.statusCode).toBe(409);
    expect(refused.json().code).toBe('file_changed');
    expect(readFileSync(join(api.folder, 'OVERVIEW.md'), 'utf8')).toBe(
      '# My own notes\n',
    );
    const seen = await status();
    expect(seen).toMatchObject({ exists: true, same: false });
    // Agreeing to an older version of the file is refused too.
    writeFileSync(join(api.folder, 'OVERVIEW.md'), '# Edited again\n');
    expect((await write({ replaceDigest: seen.digest })).statusCode).toBe(409);
    const now = await status();
    const replaced = await write({ replaceDigest: now.digest });
    expect(replaced.statusCode).toBe(201);
    expect(readFileSync(join(api.folder, 'OVERVIEW.md'), 'utf8')).toBe(
      project.brief.markdown,
    );

    // An Overview that changed since you looked is not written.
    project = await read();
    expect(
      (
        await api.post(`/api/projects/${projectId}/brief/file`, {
          commandId: commandId(),
          expectedSequence: project.projection.brief.lastSequence,
          path: 'docs/plan/OVERVIEW.md',
          digest: 'sha256:stale',
        })
      ).statusCode,
    ).toBe(409);
    // A nested path is made inside the folder.
    expect(
      (
        await api.post(`/api/projects/${projectId}/brief/file`, {
          commandId: commandId(),
          expectedSequence: project.projection.brief.lastSequence,
          path: 'docs/plan/OVERVIEW.md',
          digest: project.brief.digest,
        })
      ).statusCode,
    ).toBe(201);
    expect(
      readFileSync(join(api.folder, 'docs/plan/OVERVIEW.md'), 'utf8'),
    ).toBe(project.brief.markdown);
    await api.service.close();
  });

  it('refuses paths outside the folder, inside .git, or through a symlink', async () => {
    const api = setup();
    const created = CommandResponseSchema.parse(
      (
        await api.post('/api/projects', {
          commandId: commandId(),
          name: 'Digest',
          repositoryPath: api.folder,
        })
      ).json(),
    );
    const projectId = created.project.projection.projectId;
    for (const path of ['../OVERVIEW.md', '/etc/x.md', '.git/x.md', 'a.txt']) {
      const response = await api.get(
        `/api/projects/${projectId}/brief/file?path=${encodeURIComponent(path)}`,
      );
      expect(response.statusCode, path).toBe(400);
    }
    const outside = join(api.root, 'outside');
    mkdirSync(outside);
    symlinkSync(outside, join(api.folder, 'linked'));
    const linked = await api.get(
      `/api/projects/${projectId}/brief/file?path=linked/OVERVIEW.md`,
    );
    expect(linked.statusCode).toBe(403);
    const project = ProjectResponseSchema.parse(
      (await api.get(`/api/projects/${projectId}`)).json(),
    );
    const write = await api.post(`/api/projects/${projectId}/brief/file`, {
      commandId: commandId(),
      expectedSequence: project.projection.brief.lastSequence,
      path: 'linked/OVERVIEW.md',
      digest: project.brief.digest,
    });
    expect(write.statusCode).toBe(403);
    await api.service.close();
  });

  it('asks for a folder first', async () => {
    const api = setup();
    const created = CommandResponseSchema.parse(
      (
        await api.post('/api/projects', {
          commandId: commandId(),
          name: 'No folder',
        })
      ).json(),
    );
    const response = await api.get(
      `/api/projects/${created.project.projection.projectId}/brief/file`,
    );
    expect(response.statusCode).toBe(409);
    expect(response.json().code).toBe('folder_required');
    await api.service.close();
  });
});
