import { useState } from "react";
import { createProject, deleteProject, updateProject, type ProjectRow } from "./api";

export function ProjectManager({ projects, onClose }: { projects: ProjectRow[]; onClose: () => void }) {
  const [name, setName] = useState("");
  const [color, setColor] = useState("#5b8def");
  const [globs, setGlobs] = useState("");
  const [keywords, setKeywords] = useState("");

  const splitList = (v: string) => v.split(",").map((x) => x.trim()).filter(Boolean);

  async function add() {
    if (!name.trim()) return;
    await createProject({ name, color, cwdGlobs: splitList(globs), titleKeywords: splitList(keywords) });
    setName(""); setGlobs(""); setKeywords("");
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h3>Manage projects</h3>
          <button onClick={onClose}>close</button>
        </div>
        <div className="proj-list">
          {projects.map((p) => (
            <div key={p.id} className="proj-row">
              <input
                type="color"
                value={p.color}
                onChange={(e) => void updateProject(p.id, { color: e.target.value })}
              />
              <input
                defaultValue={p.name}
                onBlur={(e) => e.target.value.trim() && void updateProject(p.id, { name: e.target.value.trim() })}
              />
              <input
                defaultValue={p.cwdGlobs.join(", ")}
                placeholder="cwd globs"
                onBlur={(e) => void updateProject(p.id, { cwdGlobs: e.target.value.split(",").map((x) => x.trim()).filter(Boolean) })}
              />
              <input
                defaultValue={p.titleKeywords.join(", ")}
                placeholder="title keywords"
                onBlur={(e) => void updateProject(p.id, { titleKeywords: e.target.value.split(",").map((x) => x.trim()).filter(Boolean) })}
              />
              <button onClick={() => void deleteProject(p.id)}>delete</button>
            </div>
          ))}
        </div>
        <div className="proj-add">
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="new project name" />
          <input type="color" value={color} onChange={(e) => setColor(e.target.value)} />
          <input value={globs} onChange={(e) => setGlobs(e.target.value)} placeholder="cwd globs (comma-sep)" />
          <input value={keywords} onChange={(e) => setKeywords(e.target.value)} placeholder="title keywords (comma-sep)" />
          <button onClick={() => void add()}>add</button>
        </div>
      </div>
    </div>
  );
}
