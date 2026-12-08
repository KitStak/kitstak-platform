-- One-off (2026-12-08): give Lauren Sage her own organization, "Team 1 Supplier Services".
--
-- Runs as ONE transaction (a single DO block): either every step lands or none does.
-- Ran on production 2026-12-08, split in two calls (steps 1-3, then steps 4-5) because the
-- database tool asks for confirmation on UPDATE/DELETE. Verified after: 17 boards, 163 items,
-- 1 task copied; Lauren is deactivated:admin in Team1 and admin in the new org.
--  1. Creates the org (slug team-1-supplier-services) with CRM + Projects (manual entitlements).
--     Members: Mike (owner), Lauren (admin). Bryan, Franky, Chris and Tyler are added as
--     SWITCHED OFF members ('deactivated:member'): they cannot sign in to this org and use no seat,
--     but their names still show on the copied boards and can be picked in People columns
--     (cell-validation only accepts people who are members of the org).
--  2. Copies the 17 Team1 CRM boards Lauren is on, whole (groups, columns, views, every item),
--     into a "Project Tasks" workspace with a "Task Keeper" folder. Team1 keeps its boards.
--  3. Copies the one Projects task she reported ("Approval for Green labels") with its project
--     shell (space, project, statuses), comment, attachments and watchers. Team1 keeps the original.
--  4. Switches Lauren off in Team1 ('admin' -> 'deactivated:admin'): she stays a member, Team1
--     leaves her org switcher, and every app refuses her there. Reactivate her from
--     CRM > Admin > Users in Team1 to undo.
--  5. Her next sign in starts in the new org; her open sessions are ended.
DO $$
DECLARE
  src_org     constant uuid := '655fe43d-cb13-4a3f-abd3-91d08385a303'; -- Team1
  lauren      constant uuid := 'fdbbf03c-e306-4aa6-a1dc-41a02db74e67';
  mike        constant uuid := '1b599617-44f5-440f-ad72-60beab9849d8';
  src_ws      constant uuid := '477e92d9-da72-420f-bd10-4b9a2089082c'; -- Project Tasks
  src_folder  constant uuid := '82e2364f-7212-4061-a2f0-c38285640095'; -- Task Keeper
  src_project constant uuid := '0f1fd2a2-ed41-49b1-a2fa-e297866750ce'; -- Frida 2026 Q4 WMT C&F PDQ Trays
  src_task    constant uuid := 'e3c25a7c-4866-40e2-b1c3-5a0642994c09'; -- Approval for Green labels
  new_org     uuid := gen_random_uuid();
  new_ws      uuid := gen_random_uuid();
  new_folder  uuid := gen_random_uuid();
  new_space   uuid := gen_random_uuid();
  new_project uuid := gen_random_uuid();
  new_task    uuid := gen_random_uuid();
  ts          timestamptz := now();
  n           integer;
BEGIN
  IF EXISTS (SELECT 1 FROM core.organization WHERE slug = 'team-1-supplier-services') THEN
    RAISE EXCEPTION 'team-1-supplier-services already exists';
  END IF;

  -- 1. Organization, members, entitlements ------------------------------------------------------
  INSERT INTO core.organization (id, name, slug, created_at, metadata)
  VALUES (new_org, 'Team 1 Supplier Services', 'team-1-supplier-services', ts AT TIME ZONE 'utc',
    json_build_object(
      'source', 'team1-split', 'copiedFromOrgId', src_org, 'copiedAt', ts,
      'kitstak', json_build_object(
        'settings', json_build_object(
          'defaultWorkspaceId', new_ws, 'workspaceCreation', 'members', 'boardCreation', 'members',
          'allowedEmailDomains', '[]'::json, 'ipAllowListEnabled', false, 'ipAllowList', '[]'::json,
          'teamOwners', '{}'::json),
        'profiles', '{}'::json))::text);

  INSERT INTO core.member (organization_id, user_id, role, created_at)
  VALUES (new_org, mike, 'owner', ts AT TIME ZONE 'utc'),
         (new_org, lauren, 'admin', ts AT TIME ZONE 'utc');
  INSERT INTO core.member (organization_id, user_id, role, created_at)
  SELECT new_org, u.id, 'deactivated:member', ts AT TIME ZONE 'utc'
    FROM core."user" u
   WHERE u.email IN ('bryan@team-01.com', 'franky@team-01.com', 'chris@team-01.com', 'tyler.bucholz@team-01.com');
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 4 THEN RAISE EXCEPTION 'expected 4 placeholder members, got %', n; END IF;

  INSERT INTO core.entitlements (org_id, module, status, source)
  VALUES (new_org, 'crm', 'active', 'manual'), (new_org, 'projects', 'active', 'manual');

  -- 2. CRM: workspace, folder, boards -----------------------------------------------------------
  INSERT INTO crm.workspaces (id, org_id, name, description, icon, color, kind, position, created_by, created_at, updated_at)
  SELECT new_ws, new_org, name, description, icon, color, kind, position, mike, ts, ts
    FROM crm.workspaces WHERE id = src_ws AND org_id = src_org;

  INSERT INTO crm.workspace_members (org_id, workspace_id, user_id, role, created_at, updated_at)
  VALUES (new_org, new_ws, mike, 'owner', ts, ts), (new_org, new_ws, lauren, 'owner', ts, ts);

  INSERT INTO crm.folders (id, org_id, workspace_id, parent_id, name, color, position, created_by, created_at, updated_at)
  SELECT new_folder, new_org, new_ws, NULL, name, color, position, mike, ts, ts
    FROM crm.folders WHERE id = src_folder AND org_id = src_org;

  CREATE TEMP TABLE m_board ON COMMIT DROP AS
  SELECT b.id AS old_id, gen_random_uuid() AS new_id
    FROM crm.boards b
   WHERE b.org_id = src_org AND b.id IN (
     '09de2907-8218-462b-b1f1-b8c278f57849', '14b86126-d3d8-4d9c-a210-545db727399a',
     '903cd6ff-85ad-4267-8dcb-38c3b20760ce', '4d491d83-67ad-426e-9f09-4b8e40c35707',
     'bc9aaa1c-f5b2-446d-b395-140a6675add3', 'f3511563-37ed-4d90-bc0d-bdb3e0029f79',
     'fcbddeab-b197-41de-b8df-bd3ae39e93a5', '3e0c8a1e-5618-4669-be6d-db0f58510534',
     'f0b4d418-f4c2-432d-9647-e05ffc898a17', 'a6528867-5892-453e-b79f-de0778e6bd62',
     '9b0e6809-598d-45cb-8a56-8d15b8a8877c', 'c572e678-4d87-4c3f-802b-7728986875e6',
     '8f31fd43-8eb2-4149-96cb-77563e54880b', '583085b0-ca39-47ab-9a89-101336af7760',
     'f30e970b-8e3b-4905-ac3a-03e42f6d0e8a', '5ffb2c8f-999a-474d-a9be-0cabdf783e25',
     '8c8861db-052c-4802-a191-60b56f97fdf5');
  SELECT count(*) INTO n FROM m_board;
  IF n <> 17 THEN RAISE EXCEPTION 'expected 17 boards, found %', n; END IF;

  INSERT INTO crm.boards (id, org_id, workspace_id, folder_id, name, kind, description, icon, privacy,
                          item_terminology, settings, position, created_by, created_at, updated_at, archived_at, deleted_at)
  SELECT m.new_id, new_org, new_ws, new_folder, b.name, b.kind, b.description, b.icon, b.privacy,
         b.item_terminology, b.settings || jsonb_build_object('copiedFromBoardId', b.id), b.position,
         b.created_by, b.created_at, b.updated_at, b.archived_at, b.deleted_at
    FROM crm.boards b JOIN m_board m ON m.old_id = b.id;

  CREATE TEMP TABLE m_group ON COMMIT DROP AS
  SELECT g.id AS old_id, gen_random_uuid() AS new_id FROM crm.groups g JOIN m_board m ON m.old_id = g.board_id;
  INSERT INTO crm.groups (id, org_id, board_id, title, color, position, collapsed_default, created_at, updated_at, archived_at, deleted_at)
  SELECT mg.new_id, new_org, mb.new_id, g.title, g.color, g.position, g.collapsed_default, g.created_at, g.updated_at, g.archived_at, g.deleted_at
    FROM crm.groups g JOIN m_group mg ON mg.old_id = g.id JOIN m_board mb ON mb.old_id = g.board_id;

  INSERT INTO crm.columns (id, org_id, board_id, key, title, description, type, scope, settings, width, position,
                           hidden, required, created_by, created_at, updated_at, deleted_at)
  SELECT gen_random_uuid(), new_org, mb.new_id, c.key, c.title, c.description, c.type, c.scope, c.settings, c.width, c.position,
         c.hidden, c.required, c.created_by, c.created_at, c.updated_at, c.deleted_at
    FROM crm.columns c JOIN m_board mb ON mb.old_id = c.board_id;

  INSERT INTO crm.views (id, org_id, board_id, type, name, config, position, is_default, owner_id, created_by, created_at, updated_at, deleted_at)
  SELECT gen_random_uuid(), new_org, mb.new_id, v.type, v.name, v.config, v.position, v.is_default, v.owner_id, v.created_by, v.created_at, v.updated_at, v.deleted_at
    FROM crm.views v JOIN m_board mb ON mb.old_id = v.board_id;

  CREATE TEMP TABLE m_item ON COMMIT DROP AS
  SELECT i.id AS old_id, gen_random_uuid() AS new_id FROM crm.items i JOIN m_board m ON m.old_id = i.board_id;
  INSERT INTO crm.items (id, org_id, board_id, group_id, parent_item_id, name, position, values,
                         created_by, updated_by, created_at, updated_at, archived_at, deleted_at)
  SELECT mi.new_id, new_org, mb.new_id, mg.new_id, mp.new_id, i.name, i.position, i.values,
         i.created_by, i.updated_by, i.created_at, i.updated_at, i.archived_at, i.deleted_at
    FROM crm.items i
    JOIN m_item mi ON mi.old_id = i.id
    JOIN m_board mb ON mb.old_id = i.board_id
    JOIN m_group mg ON mg.old_id = i.group_id
    LEFT JOIN m_item mp ON mp.old_id = i.parent_item_id;
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> (SELECT count(*) FROM m_item) THEN RAISE EXCEPTION 'item copy incomplete'; END IF;

  INSERT INTO crm.board_members (org_id, board_id, user_id, role, created_at, updated_at)
  SELECT new_org, mb.new_id, bm.user_id, bm.role, ts, ts
    FROM crm.board_members bm JOIN m_board mb ON mb.old_id = bm.board_id;
  INSERT INTO crm.board_members (org_id, board_id, user_id, role, created_at, updated_at)
  SELECT new_org, mb.new_id, lauren, 'owner', ts, ts FROM m_board mb
   WHERE NOT EXISTS (SELECT 1 FROM crm.board_members x WHERE x.board_id = mb.new_id AND x.user_id = lauren);

  -- 3. Projects: the one task, with its project shell ------------------------------------------
  INSERT INTO pm.spaces (id, org_id, name, description, color, icon, position, is_private, created_by, created_at, updated_at)
  SELECT new_space, new_org, s.name, s.description, s.color, s.icon, s.position, s.is_private, s.created_by, ts, ts
    FROM pm.spaces s JOIN pm.projects p ON p.space_id = s.id WHERE p.id = src_project;

  INSERT INTO pm.projects (id, org_id, space_id, key, name, description, status, health, health_note, owner_id,
                           start_date, due_date, color, icon, visibility, crm_customer_id, crm_item_id, wms_ref,
                           is_template, template_id, task_seq, position, settings, completed_at, archived_at,
                           created_by, created_at, updated_at, kind)
  SELECT new_project, new_org, new_space, p.key, p.name, p.description, p.status, p.health, p.health_note, p.owner_id,
         p.start_date, p.due_date, p.color, p.icon, p.visibility, NULL, NULL, NULL,
         false, NULL, p.task_seq, p.position, p.settings, p.completed_at, p.archived_at,
         p.created_by, p.created_at, ts, p.kind
    FROM pm.projects p WHERE p.id = src_project AND p.org_id = src_org;

  INSERT INTO pm.project_members (project_id, user_id, org_id, role, added_by, created_at)
  VALUES (new_project, mike, new_org, 'owner', mike, ts), (new_project, lauren, new_org, 'editor', mike, ts);

  CREATE TEMP TABLE m_status ON COMMIT DROP AS
  SELECT s.id AS old_id, gen_random_uuid() AS new_id FROM pm.statuses s WHERE s.project_id = src_project;
  INSERT INTO pm.statuses (id, org_id, project_id, name, category, color, position, wip_limit, is_default, created_at, updated_at)
  SELECT ms.new_id, new_org, new_project, s.name, s.category, s.color, s.position, s.wip_limit, s.is_default, ts, ts
    FROM pm.statuses s JOIN m_status ms ON ms.old_id = s.id;

  INSERT INTO pm.tasks (id, org_id, project_id, number, title, description, status_id, section_id, priority,
                        assignee_id, reporter_id, start_date, due_date, estimate_points, estimate_minutes,
                        parent_task_id, position, is_milestone, milestone_id, custom_fields, recurrence,
                        completed_at, created_by, created_at, updated_at, deleted_at, kind)
  SELECT new_task, new_org, new_project, t.number, t.title, t.description, ms.new_id, NULL, t.priority,
         t.assignee_id, t.reporter_id, t.start_date, t.due_date, t.estimate_points, t.estimate_minutes,
         NULL, t.position, t.is_milestone, NULL, t.custom_fields, t.recurrence,
         t.completed_at, t.created_by, t.created_at, t.updated_at, t.deleted_at, t.kind
    FROM pm.tasks t JOIN m_status ms ON ms.old_id = t.status_id WHERE t.id = src_task;
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 1 THEN RAISE EXCEPTION 'task copy failed'; END IF;

  CREATE TEMP TABLE m_comment ON COMMIT DROP AS
  SELECT c.id AS old_id, gen_random_uuid() AS new_id FROM pm.comments c WHERE c.task_id = src_task;
  INSERT INTO pm.comments (id, org_id, project_id, task_id, parent_comment_id, author_id, body, mentions, reactions,
                           edited_at, created_at, updated_at, deleted_at)
  SELECT mc.new_id, new_org, new_project, new_task, mp.new_id, c.author_id, c.body, c.mentions, c.reactions,
         c.edited_at, c.created_at, c.updated_at, c.deleted_at
    FROM pm.comments c JOIN m_comment mc ON mc.old_id = c.id LEFT JOIN m_comment mp ON mp.old_id = c.parent_comment_id;

  INSERT INTO pm.attachments (id, org_id, project_id, task_id, comment_id, name, content_type, size_bytes,
                              storage, storage_key, data, uploaded_by, created_at, deleted_at)
  SELECT gen_random_uuid(), new_org, new_project, new_task, mc.new_id, a.name, a.content_type, a.size_bytes,
         a.storage, a.storage_key, a.data, a.uploaded_by, a.created_at, a.deleted_at
    FROM pm.attachments a LEFT JOIN m_comment mc ON mc.old_id = a.comment_id WHERE a.task_id = src_task;

  INSERT INTO pm.watchers (task_id, user_id, org_id, created_at)
  SELECT new_task, w.user_id, new_org, w.created_at FROM pm.watchers w WHERE w.task_id = src_task;

  -- 4. Switch Lauren off in Team1 (stays a member; reversible) ----------------------------------
  UPDATE core.member SET role = 'deactivated:' || role
   WHERE organization_id = src_org AND user_id = lauren AND role NOT LIKE 'deactivated:%';
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 1 THEN RAISE EXCEPTION 'expected to switch off 1 Team1 membership, got %', n; END IF;

  -- 5. Start her next sign in in the new org; end open sessions --------------------------------
  INSERT INTO core.user_last_org (user_id, org_id, updated_at) VALUES (lauren, new_org, ts)
  ON CONFLICT (user_id) DO UPDATE SET org_id = EXCLUDED.org_id, updated_at = EXCLUDED.updated_at;
  DELETE FROM core.session WHERE user_id = lauren;
END $$;
