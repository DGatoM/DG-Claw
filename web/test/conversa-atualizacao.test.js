require('./pasta-temporaria');
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const fonte=fs.readFileSync(require('node:path').join(__dirname, '../public/conversa.js'),'utf8');
const bloco=fonte.slice(fonte.indexOf('function integra(d) {'),fonte.indexOf('/* ── Carregar:',fonte.indexOf('function integra(d) {')));
test('SSE corrige origem mantendo ID, ordem e contador de novas mensagens',()=>{
 let renders=0;
 const c=vm.createContext({msgs:[{id:'a',ep:1,origin:'rotina'},{id:'b',ep:2,origin:'dono'}],novasAbaixo:0,retiradas:new Set(),
 maisAntigas:false,maisNovas:false,contadasAbaixo:new Set(),distanciaDoFim:()=>200,maiorEp:()=>2,
 limpaPendentes(){},render(){renders++},atualizaSeta(){},trataAvisosThread(){},ouvintesChegada:[],console});
 vm.runInContext(bloco,c);c.integra({novas:[{id:'a',ep:1,origin:'agente'}],sumidas:[]});
 assert.equal(c.msgs.length,2);assert.equal(c.msgs[0].origin,'agente');assert.equal(c.novasAbaixo,0);assert.equal(renders,1);
});
test('SSE com mensagem mais velha que a janela não abre lacuna no histórico',()=>{
 const roda=(maisAntigas)=>{
  const c=vm.createContext({msgs:[{id:'m941',ep:941},{id:'m942',ep:942}],novasAbaixo:0,retiradas:new Set(),maisAntigas,ehAgente:()=>false,
  distanciaDoFim:()=>0,maiorEp:()=>942,limpaPendentes(){},render(){},atualizaSeta(){},trataAvisosThread(){},ouvintesChegada:[],console});
  vm.runInContext('const menorEp = () => msgs.reduce((m, x) => Math.min(m, x.ep), Infinity);'+bloco,c);
  c.integra({novas:[{id:'m100',ep:100,marca:'resultado'},{id:'m942',ep:942,marca:'resultado'},{id:'m943',ep:943}],sumidas:[]});
  return c.msgs;
 };
 assert.deepEqual(roda(true).map(m=>m.id),['m941','m942','m943']);
 assert.equal(roda(true)[1].marca,'resultado');
 assert.deepEqual(roda(false).map(m=>m.id),['m100','m941','m942','m943'],'com o histórico inteiro na tela, entra no lugar');
});
