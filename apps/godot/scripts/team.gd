extends Control
## Tela de equipe/formação (Fase 3, segunda tela): slots 1–2 na
## frente e 3–4 na retaguarda, roster recrutado e bônus do
## esquadrão, tudo do GET /roster. Trocar um slot só muda a seleção
## local; salvar (PUT /roster/formation) devolve o overview com o
## bônus recalculado pelo servidor, que é a autoridade — o cliente
## não recalcula regra de jogo. O catálogo abaixo recruta via
## POST /roster/recruit, também com custo e bloqueios do servidor.

const ROLE_LABELS := {
	"VANGUARD": "Vanguarda",
	"STRIKER": "Atacante",
	"SUPPORT": "Suporte",
	"CONTROL": "Controle",
}

var _overview: Dictionary = {}
## position (int) -> ninjaCode (String), seleção ainda não salva.
var _assignments: Dictionary = {}
var _busy := false
var _busy_code := ""

@onready var _header: Label = %Header
@onready var _bonus: Label = %Bonus
@onready var _slots: GridContainer = %Slots
@onready var _save: Button = %Save
@onready var _roster: VBoxContainer = %Roster
@onready var _catalog: VBoxContainer = %Catalog
@onready var _message: Label = %Message
@onready var _back: Button = %Back


func _ready() -> void:
	_save.pressed.connect(_on_save_pressed)
	_back.pressed.connect(_on_back_pressed)
	await _load()


func _load(preserve_message: String = "") -> void:
	if preserve_message.is_empty():
		_message.text = "Carregando equipe..."
	var result := await ApiClient.roster_overview()
	if result.ok:
		_render(result.data)
		_message.text = preserve_message
	elif result.status == 401:
		get_tree().change_scene_to_file("res://scenes/login.tscn")
	else:
		_message.text = preserve_message if not preserve_message.is_empty() else result.message
		# Sem overview carregado, salvar mandaria uma formação vazia.
		_save.disabled = _busy or _overview.is_empty()


func _render(overview: Dictionary) -> void:
	_overview = overview
	_assignments.clear()
	var slots: Array = overview.get("slots", [])
	for slot in slots:
		if slot is Dictionary and slot.get("ninja") is Dictionary:
			var ninja: Dictionary = slot.get("ninja", {})
			_assignments[int(slot.get("position", 0))] = str(ninja.get("code", ""))
	_header.text = "Equipe — %d ryō  •  Poder da formação %d" % [
		int(overview.get("gold", 0)),
		int(overview.get("power", 0)),
	]
	var bonus: Dictionary = overview.get("bonus", {})
	_bonus.text = (
		"Bônus da formação: +%d HP  •  +%d chakra  •  +%d dano  •  "
		+ "+%d técnica  •  +%d chakra na guarda  •  %d%% de defesa"
	) % [
		int(bonus.get("maxHp", 0)),
		int(bonus.get("maxChakra", 0)),
		int(bonus.get("damageBonus", 0)),
		int(bonus.get("techniqueBonus", 0)),
		int(bonus.get("guardChakra", 0)),
		int(round(float(bonus.get("damageReduction", 0.0)) * 100.0)),
	]
	_save.disabled = _busy
	_render_slots()
	_render_roster()
	_render_catalog()


func _clear(container: Container) -> void:
	for child in container.get_children():
		container.remove_child(child)
		child.queue_free()


func _render_slots() -> void:
	_clear(_slots)
	var roster: Array = _overview.get("roster", [])
	for position in range(1, 5):
		_slots.add_child(_slot_card(position, roster))


func _slot_card(position: int, roster: Array) -> VBoxContainer:
	var card := VBoxContainer.new()
	card.custom_minimum_size = Vector2(300, 0)
	card.add_theme_constant_override("separation", 2)

	var title := Label.new()
	title.text = "%d — %s" % [position, "Frente" if position <= 2 else "Retaguarda"]
	title.add_theme_font_size_override("font_size", 20)
	card.add_child(title)

	var code := str(_assignments.get(position, ""))
	var ninja := _ninja_by_code(code)
	var occupant := Label.new()
	occupant.text = str(ninja.get("name", "")) if not ninja.is_empty() else "Posição livre"
	card.add_child(occupant)

	var detail := Label.new()
	detail.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	if ninja.is_empty():
		detail.text = "Escolha um shinobi recrutado para este posto."
	else:
		detail.text = "%s  •  Nv. %d  •  %d de poder" % [
			_role_label(str(ninja.get("role", ""))),
			int(ninja.get("level", 0)),
			int(ninja.get("power", 0)),
		]
	card.add_child(detail)

	var option := OptionButton.new()
	option.disabled = _busy or roster.is_empty()
	option.add_item("— vazio —")
	option.set_item_metadata(0, "")
	var selected_index := 0
	for entry in roster:
		if not (entry is Dictionary):
			continue
		var entry_code := str(entry.get("code", ""))
		# Um ninja só ocupa um slot: fora da lista se já estiver em outro.
		if entry_code != code and _assignments.values().has(entry_code):
			continue
		option.add_item("%s  •  %s" % [
			str(entry.get("name", "")),
			_role_label(str(entry.get("role", ""))),
		])
		var index := option.item_count - 1
		option.set_item_metadata(index, entry_code)
		if entry_code == code:
			selected_index = index
	option.selected = selected_index
	option.item_selected.connect(_on_slot_selected.bind(position, option))
	card.add_child(option)
	return card


func _render_roster() -> void:
	_clear(_roster)
	var roster: Array = _overview.get("roster", [])
	if roster.is_empty():
		var empty := Label.new()
		empty.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
		empty.text = (
			"Nenhum ninja recrutado ainda. Recrute pelo catálogo "
			+ "abaixo para montar sua formação."
		)
		_roster.add_child(empty)
		return
	for ninja in roster:
		if ninja is Dictionary:
			_roster.add_child(_roster_row(ninja))


func _roster_row(ninja: Dictionary) -> VBoxContainer:
	var row := VBoxContainer.new()
	row.add_theme_constant_override("separation", 2)

	var title := Label.new()
	title.text = str(ninja.get("name", ""))
	title.add_theme_font_size_override("font_size", 18)
	row.add_child(title)

	var saved_position: Variant = ninja.get("position")
	var position_text := (
		"Posição salva %d" % int(saved_position)
		if saved_position != null
		else "Reserva"
	)
	var detail := Label.new()
	detail.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	detail.text = "%s  •  Raridade %d  •  Nv. %d  •  %d★  •  Poder %d  •  %s\n%s" % [
		_role_label(str(ninja.get("role", ""))),
		int(ninja.get("rarity", 0)),
		int(ninja.get("level", 0)),
		int(ninja.get("stars", 0)),
		int(ninja.get("power", 0)),
		position_text,
		str(ninja.get("description", "")),
	]
	row.add_child(detail)
	row.add_child(HSeparator.new())
	return row


func _render_catalog() -> void:
	_clear(_catalog)
	var catalog: Array = _overview.get("catalog", [])
	if catalog.is_empty():
		var empty := Label.new()
		empty.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
		empty.text = "Todos os ninjas do catálogo já fazem parte da sua equipe."
		_catalog.add_child(empty)
		return
	for ninja in catalog:
		if ninja is Dictionary:
			_catalog.add_child(_catalog_row(ninja))


func _catalog_row(ninja: Dictionary) -> VBoxContainer:
	var row := VBoxContainer.new()
	row.add_theme_constant_override("separation", 2)

	var code := str(ninja.get("code", ""))
	var title := Label.new()
	title.text = str(ninja.get("name", ""))
	title.add_theme_font_size_override("font_size", 18)
	row.add_child(title)

	var detail := Label.new()
	detail.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	detail.text = "%s  •  Raridade %d  •  %d ryō  •  Nível %d\n%s" % [
		_role_label(str(ninja.get("role", ""))),
		int(ninja.get("rarity", 0)),
		int(ninja.get("recruitCost", 0)),
		int(ninja.get("requiredLevel", 0)),
		str(ninja.get("description", "")),
	]
	row.add_child(detail)

	var button := Button.new()
	if _busy_code == code:
		button.text = "Recrutando..."
		button.disabled = true
	elif _busy:
		button.text = "Recrutar"
		button.disabled = true
	elif bool(ninja.get("locked", false)):
		button.text = "Requer nível %d" % int(ninja.get("requiredLevel", 0))
		button.disabled = true
	elif not bool(ninja.get("affordable", false)):
		button.text = "Sem ryō (%d)" % int(ninja.get("recruitCost", 0))
		button.disabled = true
	else:
		button.text = "Recrutar · %d ryō" % int(ninja.get("recruitCost", 0))
		button.pressed.connect(_on_recruit_pressed.bind(code))
	row.add_child(button)

	row.add_child(HSeparator.new())
	return row


func _on_recruit_pressed(ninja_code: String) -> void:
	if _busy:
		return
	_busy = true
	_busy_code = ninja_code
	_save.disabled = true
	_message.text = "Recrutando..."
	_render_slots()
	_render_catalog()
	# Seleção de formação ainda não salva não se perde no reload.
	var unsaved := _assignments.duplicate()
	var result := await ApiClient.roster_recruit(ninja_code)
	_busy = false
	_busy_code = ""
	if result.ok:
		var ninja: Dictionary = result.data.get("ninja", {})
		var message := "%s entrou para a sua equipe." % str(ninja.get("name", "Ninja"))
		await _load(message)
		_restore_assignments(unsaved)
	elif result.status == 401:
		get_tree().change_scene_to_file("res://scenes/login.tscn")
	else:
		# Erro do servidor na tela e lista recarregada do overview,
		# sem perder a mensagem de erro nem a seleção não salva.
		await _load(result.message)
		_restore_assignments(unsaved)


func _restore_assignments(unsaved: Dictionary) -> void:
	if _overview.is_empty() or unsaved.is_empty():
		return
	var restored: Dictionary = {}
	for position in unsaved:
		if not _ninja_by_code(str(unsaved[position])).is_empty():
			restored[position] = unsaved[position]
	if restored != _assignments:
		_assignments = restored
		_render_slots()


func _ninja_by_code(code: String) -> Dictionary:
	if code.is_empty():
		return {}
	var roster: Array = _overview.get("roster", [])
	for ninja in roster:
		if ninja is Dictionary and str(ninja.get("code", "")) == code:
			return ninja
	return {}


func _role_label(role: String) -> String:
	return str(ROLE_LABELS.get(role, role))


func _on_slot_selected(index: int, position: int, option: OptionButton) -> void:
	var code := str(option.get_item_metadata(index))
	if code.is_empty():
		_assignments.erase(position)
	else:
		_assignments[position] = code
	_message.text = "Formação alterada — salve para aplicar o bônus."
	# Reconstrói os slots para atualizar ocupante e opções livres.
	call_deferred("_render_slots")


func _on_save_pressed() -> void:
	if _busy:
		return
	_busy = true
	_save.disabled = true
	_message.text = "Salvando formação..."
	var slots: Array = []
	for position in range(1, 5):
		if _assignments.has(position):
			slots.append({
				"position": position,
				"ninjaCode": str(_assignments[position]),
			})
	var result := await ApiClient.roster_set_formation(slots)
	_busy = false
	if result.ok:
		_render(result.data)
		_message.text = "Formação salva. O bônus entra no próximo confronto."
	elif result.status == 401:
		get_tree().change_scene_to_file("res://scenes/login.tscn")
	else:
		# Erro do servidor na tela e lista recarregada do overview,
		# sem perder a mensagem de erro.
		await _load(result.message)


func _on_back_pressed() -> void:
	get_tree().change_scene_to_file("res://scenes/character.tscn")
