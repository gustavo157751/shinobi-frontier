extends Control
## Tela de missões (Fase 3, primeira tela): lista do GET /missions com
## estado por missão — disponível, ativa, concluída, bloqueada por
## nível ou sem energia. Aceitar (POST /missions/accept) cria a
## batalha no servidor e cai na tela de combate da Fase 2, que retoma
## via GET /combat/current sem cobrar energia de novo.
##
## O servidor é a autoridade: custo, bloqueio e recompensa exibidos
## vêm do overview; erro do accept (409 de concorrência, energia
## insuficiente) aparece na tela sem travar a lista.

var _busy := false

@onready var _header: Label = %Header
@onready var _list: VBoxContainer = %List
@onready var _message: Label = %Message
@onready var _back: Button = %Back


func _ready() -> void:
	_back.pressed.connect(_on_back_pressed)
	await _load()


func _load() -> void:
	_message.text = "Carregando missões..."
	var result := await ApiClient.missions_overview()
	if result.ok:
		_message.text = ""
		_render(result.data)
	elif result.status == 401:
		get_tree().change_scene_to_file("res://scenes/login.tscn")
	else:
		_message.text = result.message


func _render(overview: Dictionary) -> void:
	_header.text = "Missões — Nível %d  •  Energia %d/%d" % [
		int(overview.get("level", 0)),
		int(overview.get("energy", 0)),
		int(overview.get("maxEnergy", 0)),
	]
	for child in _list.get_children():
		child.queue_free()
	var missions: Array = overview.get("missions", [])
	for mission in missions:
		if mission is Dictionary:
			_list.add_child(_mission_row(mission))


func _mission_row(mission: Dictionary) -> VBoxContainer:
	var row := VBoxContainer.new()
	row.add_theme_constant_override("separation", 2)

	var status := str(mission.get("status", ""))
	var title := Label.new()
	title.text = "%s  (Nv. %d, %d de energia)" % [
		str(mission.get("name", "")),
		int(mission.get("requiredLevel", 0)),
		int(mission.get("energyCost", 0)),
	]
	title.add_theme_font_size_override("font_size", 20)
	row.add_child(title)

	var enemy: Dictionary = mission.get("enemy", {})
	var rewards: Dictionary = mission.get("rewards", {})
	var detail := Label.new()
	detail.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	detail.text = "%s\nInimigo: %s (Nv. %d)  •  Recompensa: %s" % [
		str(mission.get("description", "")),
		str(enemy.get("name", "")),
		int(enemy.get("level", 0)),
		_rewards_text(rewards),
	]
	row.add_child(detail)

	var button := Button.new()
	if status == "ACTIVE":
		button.text = "Em andamento — retomar combate"
		button.pressed.connect(_on_resume_pressed)
	elif status == "COMPLETED":
		button.text = "Concluída"
		button.disabled = true
	elif bool(mission.get("locked", false)):
		button.text = "Requer nível %d" % int(mission.get("requiredLevel", 0))
		button.disabled = true
	elif not bool(mission.get("affordable", false)):
		button.text = "Energia insuficiente (%d)" % int(mission.get("energyCost", 0))
		button.disabled = true
	else:
		button.text = "Aceitar missão"
		button.disabled = _busy
		button.pressed.connect(_on_accept_pressed.bind(str(mission.get("code", ""))))
	row.add_child(button)

	row.add_child(HSeparator.new())
	return row


func _rewards_text(rewards: Dictionary) -> String:
	var parts: Array[String] = [
		"+%d XP" % int(rewards.get("experience", 0)),
		"+%d ryō" % int(rewards.get("gold", 0)),
	]
	var items: Array = rewards.get("items", [])
	for item in items:
		if item is Dictionary:
			parts.append("+%d× %s" % [int(item.get("quantity", 0)), str(item.get("name", ""))])
	return ", ".join(parts)


func _on_accept_pressed(mission_code: String) -> void:
	if _busy:
		return
	_busy = true
	_message.text = "Aceitando missão..."
	var result := await ApiClient.missions_accept(mission_code)
	_busy = false
	if result.ok:
		get_tree().change_scene_to_file("res://scenes/combat.tscn")
	elif result.status == 401:
		get_tree().change_scene_to_file("res://scenes/login.tscn")
	else:
		_message.text = result.message
		await _load()


func _on_resume_pressed() -> void:
	get_tree().change_scene_to_file("res://scenes/combat.tscn")


func _on_back_pressed() -> void:
	get_tree().change_scene_to_file("res://scenes/character.tscn")
