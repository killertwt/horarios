# Horários de transportes

Site estático com as próximas partidas:

- **Autocarros** Carris Metropolitana 3620 e 3626 (tempo real via API pública + horário oficial em `data/bus.json`)
- **Fertagus** Lisboa ↔ Setúbal (horário oficial em `data/fertagus.json`, inclui comboios até Coina e composição dupla)
- **Metro de Lisboa** linhas Amarela e Verde (estimativas por intervalos em `data/metro.json`)

Publicado com GitHub Pages (ramo `main`, pasta raiz). Os horários fixos precisam de ser atualizados quando os operadores os mudarem.

## Atualização automática

Todas as segundas-feiras, a tarefa `.github/workflows/atualizar-horarios.yml` corre `tools/gen_bus.py`, que vai buscar o horário oficial da Carris Metropolitana e atualiza `data/bus.json` se tiver mudado. Pode ser corrida à mão em **Actions → Atualizar horários dos autocarros → Run workflow**.

O horário da Fertagus (`data/fertagus.json`) não tem atualização automática: quando a Fertagus publicar um horário novo, é preciso gerá-lo outra vez.
