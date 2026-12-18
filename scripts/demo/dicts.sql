insert into catalog."RoomType"(id,code,names,"sortOrder","updatedAt") values
 ('rt-std','STD','{"ru":"Стандарт","az":"Standart","en":"Standard"}',1,now()),
 ('rt-sup','SUP','{"ru":"Улучшенный","az":"Superior","en":"Superior"}',2,now()),
 ('rt-dlx','DLX','{"ru":"Делюкс","az":"Deluxe","en":"Deluxe"}',3,now()),
 ('rt-fam','FAM','{"ru":"Семейный","az":"Ailə","en":"Family"}',4,now()) on conflict do nothing;
insert into catalog."PlacementType"(id,code,names,"sortOrder","updatedAt") values
 ('pt-dbl','DBL','{"ru":"DBL — двухместное","az":"DBL","en":"DBL — double"}',1,now()),
 ('pt-sgl','SGL','{"ru":"SGL — одноместное","az":"SGL","en":"SGL — single"}',2,now()),
 ('pt-trpl','TRPL','{"ru":"TRPL — трёхместное","az":"TRPL","en":"TRPL — triple"}',3,now()) on conflict do nothing;
insert into catalog."MealType"(id,code,names,"sortOrder","updatedAt") values
 ('mt-bb','BB','{"ru":"BB — завтраки","az":"BB — səhər yeməyi","en":"BB — breakfast"}',1,now()),
 ('mt-hb','HB','{"ru":"HB — полупансион","az":"HB","en":"HB — half board"}',2,now()),
 ('mt-ai','AI','{"ru":"AI — всё включено","az":"AI — hər şey daxil","en":"AI — all inclusive"}',3,now()) on conflict do nothing;
insert into catalog."ViewType"(id,code,names,"sortOrder","updatedAt") values
 ('vw-city','CITY','{"ru":"Вид на город","az":"Şəhər mənzərəsi","en":"City view"}',1,now()),
 ('vw-sea','SEA','{"ru":"Вид на море","az":"Dəniz mənzərəsi","en":"Sea view"}',2,now()) on conflict do nothing;
insert into catalog."AirlineClass"(id,code,names,"sortOrder","updatedAt") values
 ('ac-y','Y','{"ru":"Эконом","az":"Ekonom","en":"Economy"}',1,now()),
 ('ac-c','C','{"ru":"Бизнес","az":"Biznes","en":"Business"}',2,now()) on conflict do nothing;
insert into catalog."BaggageAllowance"(id,code,names,"sortOrder","updatedAt") values
 ('bg-20','20KG','{"ru":"20 кг","az":"20 kq","en":"20 kg"}',1,now()),
 ('bg-23','23KG','{"ru":"23 кг","az":"23 kq","en":"23 kg"}',2,now()) on conflict do nothing;
insert into geo."GeoAirport"(id,"cityId",code,names,"timeZone","updatedAt")
select 'ap-fco', ci.id, 'FCO', '{"ru":"Фьюмичино","en":"Fiumicino","az":"Fyumiçino"}', 'Europe/Rome', now()
from geo."GeoCity" ci where ci.names->>'ru'='Рим' on conflict do nothing;
